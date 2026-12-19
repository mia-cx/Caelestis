import { TRANSPARENT_INDEX, tileKey } from '@caelestis/shared'
import type { BlobStore } from '../ports/index.js'
import type { TemplateVersionRecord } from '../templates/store.js'
import { readTargetChunk } from './classification.js'
import type { HistoryStore, MissCredit, MissedPixel } from './history/store.js'

/**
 * Credit the pixels painters placed before a template was updated to want them. Each stored miss
 * is compared with the new version's artwork; the pixels it now wants count as correct for the
 * paint that placed them, on that paint's day and painter bucket, and the rest stay for later
 * versions. Earlier versions' counts are only added to, so their history and switch dates stand.
 */
export const rescorePaintMisses = async (
  ports: { readonly blobs: BlobStore; readonly sql: HistoryStore },
  version: TemplateVersionRecord,
): Promise<void> => {
  const misses = await ports.sql.readPaintMisses(version.templateId)
  if (misses.length === 0) return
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
  const credits = misses.map((miss): MissCredit => {
    const remaining = miss.pixels.filter((pixel) => !wants(pixel))
    return { miss, credited: miss.pixels.length - remaining.length, remaining }
  })
  await ports.sql.creditPaintMisses(credits)
}
