import { type Seconds, seconds, TRANSPARENT_INDEX, tileKey } from '@caelestis/shared'
import type { BlobStore } from '../ports/index.js'
import type { TemplateStore } from '../templates/store.js'
import { readTargetChunk } from './classification.js'
import type { HistoryStore, MissCredit, MissedPixel, PaintMissKey } from './history/store.js'

/** Stored miss rows scored per round trip; each holds at most a few thousand pixels. */
const RESCORE_PAGE_ROWS = 100

/** Rereads of one page that a concurrent rescore keeps changing before this one gives up. */
const MAX_PAGE_ATTEMPTS = 5

/** How long a paint can wait for the update that wants it: then its misses are forgotten. */
export const PAINT_MISS_RETENTION_SECONDS: Seconds = seconds(30 * 24 * 60 * 60)

const nowSeconds = (): Seconds => seconds(Math.floor(Date.now() / 1_000))

/**
 * Credit the pixels painters placed before a template was updated to want them. Only the current
 * artwork credits: a version replaced before or during its rescore credits nothing more, and the
 * newer version's rescore takes over. Every stored miss not yet scored against the template's
 * current version is compared with its artwork: wanted pixels count as correct, or as placed and
 * correct on what was a hole, for the paint that placed them, on that paint's day and painter
 * bucket. The rest stay for later versions. Earlier versions' counts are only added to, so their
 * history and switch dates stand.
 *
 * Safe to run any number of times, concurrently too: a row is credited by whichever run claims it
 * first, and rows another run changed are read again. A run that fails part way leaves its rows on
 * the older version, where the gc job finds them (`listStaleMissTemplates`).
 */
export const rescorePaintMisses = async (
  ports: { readonly blobs: BlobStore; readonly sql: HistoryStore & TemplateStore },
  templateId: string,
): Promise<void> => {
  const template = await ports.sql.readTemplate(templateId)
  if (template?.currentVersionId == null) return
  const version = await ports.sql.readTemplateVersion(template.currentVersionId)
  if (version === null) return
  const chunks = new Map(
    await Promise.all(
      version.chunks.map(
        async (chunk) =>
          [
            tileKey({ x: chunk.tileX, y: chunk.tileY }),
            await readTargetChunk(ports, { ...version, ...chunk }),
          ] as const,
      ),
    ),
  )
  const wants = ([tileX, tileY, x, y, colour]: MissedPixel): boolean => {
    const chunk = chunks.get(tileKey({ x: tileX, y: tileY }))
    if (chunk == null) return false
    const { rect, indices } = chunk
    if (x < rect.left || x >= rect.left + rect.width || y < rect.top || y >= rect.top + rect.height)
      return false
    const wanted = indices[(y - rect.top) * rect.width + (x - rect.left)] ?? TRANSPARENT_INDEX
    return wanted !== TRANSPARENT_INDEX && wanted === colour
  }

  let after: PaintMissKey | null = null
  for (;;) {
    let page = await ports.sql.readPaintMisses(templateId, after, RESCORE_PAGE_ROWS)
    if (page.length === 0) return
    for (let attempt = 1; ; attempt++) {
      const credits = page
        .filter((miss) => miss.versionId !== version.versionId)
        .map((miss): MissCredit => {
          const wanted = miss.pixels.filter(wants)
          return {
            miss,
            versionId: version.versionId,
            corrected: wanted.filter((pixel) => pixel[5] === 1).length,
            added: wanted.filter((pixel) => pixel[5] === 0).length,
            remaining: miss.pixels.filter((pixel) => !wants(pixel)),
          }
        })
      const lost = await ports.sql.creditPaintMisses(credits, nowSeconds())
      if (lost === 0) break
      // A newer version owns what is left: its own rescore credits what it wants.
      const head = await ports.sql.readTemplate(templateId)
      if (head?.currentVersionId !== version.versionId) return
      // Another run changed some of these rows first: read the page again and score what is left.
      if (attempt === MAX_PAGE_ATTEMPTS)
        throw new Error(`rescoring ${templateId} kept losing to concurrent rescores`)
      page = await ports.sql.readPaintMisses(templateId, after, RESCORE_PAGE_ROWS)
    }
    const last = page.at(-1)
    if (last === undefined || page.length < RESCORE_PAGE_ROWS) return
    after = { eventId: last.eventId, part: last.part }
  }
}
