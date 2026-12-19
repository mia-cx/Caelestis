import { type Seconds, seconds, TRANSPARENT_INDEX, tileKey } from '@caelestis/shared'
import type { BlobStore } from '../ports/index.js'
import type { TemplateStore } from '../templates/store.js'
import { readTargetChunk } from './classification.js'
import {
  CREDIT_STATEMENTS,
  type HistoryStore,
  type MissCredit,
  type MissedPixel,
  type PaintMissKey,
} from './history/store.js'

/**
 * Stored miss rows read at once. The rows a version wants nothing from are stamped in one
 * statement binding each row's key, within D1's 100 bound parameters.
 */
const RESCORE_PAGE_ROWS = 40

/** Rereads of one page that a concurrent rescore keeps changing before this one gives up. */
const MAX_PAGE_ATTEMPTS = 5

/** Statements reading the template, its version and its artwork before the first page. */
const SETUP_STATEMENTS = 3

/**
 * Statements one rescore may spend, by default. D1's free plan allows 50 queries per Worker
 * invocation, so a rescore leaves room for the request around it; whatever it cannot reach stays
 * owed, for the next paint on the template or the gc job.
 */
export const RESCORE_STATEMENTS = 25

/** How long a paint can wait for the update that wants it: then its misses are forgotten. */
export const PAINT_MISS_RETENTION_SECONDS: Seconds = seconds(30 * 24 * 60 * 60)

/** Statements left to spend; one budget can cover several rescores in one invocation. */
export interface StatementBudget {
  left: number
}

const nowSeconds = (): Seconds => seconds(Math.floor(Date.now() / 1_000))

/**
 * Credit the pixels painters placed before a template was updated to want them. Only the current
 * artwork credits: a version replaced before or during its rescore credits nothing more, and the
 * newer version's rescore takes over. Every stored miss not yet scored against the template's
 * current version is compared with its artwork: wanted pixels count as correct, or as placed and
 * correct on what was a hole, for the paint that placed them, on that paint's day and painter
 * bucket. The rest stay for later versions. A paint past `PAINT_MISS_RETENTION_SECONDS` earns
 * nothing more. Earlier versions' counts are only added to, so their history and switch dates
 * stand.
 *
 * Safe to run any number of times, concurrently too: a row is credited by whichever run claims it
 * first, and rows another run changed are read again. Rows a run did not reach, for its budget or
 * a failure, stay on the older version, where the gc job finds them (`listStaleMissTemplates`).
 */
export const rescorePaintMisses = async (
  ports: { readonly blobs: BlobStore; readonly sql: HistoryStore & TemplateStore },
  templateId: string,
  budget: StatementBudget = { left: RESCORE_STATEMENTS },
): Promise<void> => {
  if (budget.left < SETUP_STATEMENTS + 2) return
  budget.left -= SETUP_STATEMENTS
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
  const expired = nowSeconds() - PAINT_MISS_RETENTION_SECONDS

  /** A page read within the budget, or null once the budget cannot afford a read and a write. */
  const read = async (after: PaintMissKey | null) => {
    if (budget.left < 2) return null
    budget.left -= 1
    return ports.sql.readPaintMisses(templateId, after, RESCORE_PAGE_ROWS)
  }

  let after: PaintMissKey | null = null
  for (let page = await read(after); page !== null && page.length > 0; page = await read(after)) {
    for (let attempt = 1; ; attempt++) {
      const credits = page
        .filter((miss) => miss.versionId !== version.versionId)
        .map((miss): MissCredit => {
          const wanted = miss.occurredAt < expired ? [] : miss.pixels.filter(wants)
          return {
            miss,
            versionId: version.versionId,
            corrected: wanted.filter((pixel) => pixel[5] === 1).length,
            added: wanted.filter((pixel) => pixel[5] === 0).length,
            remaining: wanted.length === 0 ? miss.pixels : miss.pixels.filter((p) => !wants(p)),
          }
        })
      // Credits in key order, as many as the budget affords; the rest stay owed.
      const affordable: MissCredit[] = []
      let cost = 0
      let stamping = false
      for (const credit of credits) {
        const wantsAny = credit.corrected + credit.added > 0
        const next = wantsAny ? CREDIT_STATEMENTS : stamping ? 0 : 1
        if (cost + next > budget.left) break
        affordable.push(credit)
        cost += next
        stamping ||= !wantsAny
      }
      if (affordable.length === 0 && credits.length > 0) return
      const lost = affordable.length === 0 ? 0 : await ports.sql.creditPaintMisses(affordable)
      budget.left -= cost
      if (lost === 0) {
        if (affordable.length < credits.length) return
        break
      }
      // A newer version owns what is left: its own rescore credits what it wants.
      budget.left -= 1
      const head = await ports.sql.readTemplate(templateId)
      if (head?.currentVersionId !== version.versionId) return
      // Another run changed some of these rows first: read the page again and score what is left.
      if (attempt === MAX_PAGE_ATTEMPTS)
        throw new Error(`rescoring ${templateId} kept losing to concurrent rescores`)
      const again = await read(after)
      if (again === null) return
      page = again
    }
    const last = page.at(-1)
    if (last === undefined || page.length < RESCORE_PAGE_ROWS) return
    after = { eventId: last.eventId, part: last.part }
  }
}
