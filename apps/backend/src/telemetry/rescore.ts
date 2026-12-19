import { type Seconds, seconds, TRANSPARENT_INDEX, tileKey } from '@caelestis/shared'
import type { BlobStore } from '../ports/index.js'
import type { TemplateStore } from '../templates/store.js'
import { readTargetChunk } from './classification.js'
import {
  CREDIT_BYTES_PER_CALL,
  CREDIT_STATEMENTS,
  CREDITS_PER_CALL,
  creditBytes,
  type HistoryStore,
  type MissCredit,
  type MissedPixel,
} from './history/store.js'

/** Rescores that keep losing rows to concurrent ones before this one gives up. */
const MAX_LOST_ROUNDS = 5

/** Statements reading the template, its version and its artwork before the first page. */
const SETUP_STATEMENTS = 3

/**
 * Statements one rescore may spend by default. D1's free plan allows 50 queries per Worker
 * invocation, so a rescore leaves room for the request around it; whatever it cannot reach stays
 * owed, for the hourly rescore job.
 */
export const RESCORE_STATEMENTS = 25

/**
 * How long before a version's publication a paint still earns its credit. A paint the version
 * wants is eligible when the version appears, however long its rescore then takes.
 */
export const PAINT_MISS_RETENTION_SECONDS: Seconds = seconds(30 * 24 * 60 * 60)

/** Statements left to spend; one budget can cover several rescores in one invocation. */
export interface StatementBudget {
  left: number
}

/**
 * Credit the pixels painters placed before a template was updated to want them. Only the current
 * artwork credits: a version replaced before or during its rescore credits nothing more, and the
 * newer version's rescore takes over. Every stored miss not yet scored against the template's
 * current version is compared with its artwork: wanted pixels count as correct, or as placed and
 * correct on what was a hole, for the paint that placed them, on that paint's day and painter
 * bucket. The rest stay for later versions. A paint older than `PAINT_MISS_RETENTION_SECONDS` when
 * the version was published earns nothing from it. Earlier versions' counts are only added to, so
 * their history and switch dates stand.
 *
 * Safe to run any number of times, concurrently too: a row is credited by whichever run claims it
 * first. Rows a run did not reach, for its budget or a failure, stay owed, and the hourly rescore
 * job (`listStaleMissTemplates`) finishes them. Each committed credit records its season in
 * `creditedSeasons` so a later failure cannot hide an earlier page from live subscribers.
 */
export const rescorePaintMisses = async (
  ports: { readonly blobs: BlobStore; readonly sql: HistoryStore & TemplateStore },
  templateId: string,
  budget: StatementBudget = { left: RESCORE_STATEMENTS },
  creditedSeasons?: Set<number>,
): Promise<void> => {
  if (budget.left < SETUP_STATEMENTS + 1 + CREDIT_STATEMENTS) return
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
  const eligibleFrom = Math.floor(version.createdAt / 1_000) - PAINT_MISS_RETENTION_SECONDS

  let lostRounds = 0
  // Each round reads the rows still owed, so rows another run finished drop out on their own.
  while (budget.left >= 1 + CREDIT_STATEMENTS) {
    budget.left -= 1
    const page = await ports.sql.readPaintMisses(templateId, version.versionId, CREDITS_PER_CALL)
    if (page.length === 0) return
    const credits = page.map((miss): MissCredit => {
      const wanted = miss.occurredAt < eligibleFrom ? [] : miss.pixels.filter(wants)
      return {
        miss,
        versionId: version.versionId,
        corrected: wanted.filter((pixel) => pixel[5] === 1).length,
        added: wanted.filter((pixel) => pixel[5] === 0).length,
        remaining: wanted.length === 0 ? miss.pixels : miss.pixels.filter((pixel) => !wants(pixel)),
      }
    })
    let lost = 0
    for (const call of byBytes(credits)) {
      // What the budget cannot reach stays owed, for the next round or the hourly job.
      if (budget.left < CREDIT_STATEMENTS) return
      budget.left -= CREDIT_STATEMENTS
      const result = await ports.sql.creditPaintMisses(call)
      lost += result.lost
      if (result.credited) creditedSeasons?.add(template.season)
    }
    if (lost === 0) continue
    if (budget.left < 1) return
    // Some rows changed first. A newer version owns what is left; otherwise read again.
    const head = await ports.sql.readTemplate(templateId)
    budget.left -= 1
    if (head?.currentVersionId !== version.versionId) return
    if (++lostRounds === MAX_LOST_ROUNDS)
      throw new Error(`rescoring ${templateId} kept losing to concurrent rescores`)
  }
}

/** Credits in key order, split into calls that each bind at most `CREDIT_BYTES_PER_CALL`. */
const byBytes = (credits: readonly MissCredit[]): MissCredit[][] => {
  const calls: MissCredit[][] = []
  let size = Number.POSITIVE_INFINITY
  for (const credit of credits) {
    const bytes = creditBytes(credit)
    if (size + bytes > CREDIT_BYTES_PER_CALL) {
      calls.push([])
      size = 0
    }
    calls.at(-1)?.push(credit)
    size += bytes
  }
  return calls
}

/** Reserve nine statements for the folds and their fence, plus the listing and gate. */
const JOB_RESCORE_STATEMENTS = 39

/** Finish outstanding rescores within one invocation's budget and return the credited seasons. */
export const rescoreOwedPaintMisses = async (ports: {
  readonly blobs: BlobStore
  readonly sql: HistoryStore & TemplateStore
}): Promise<ReadonlySet<number>> => {
  const credited = new Set<number>()
  const budget = { left: JOB_RESCORE_STATEMENTS }
  for (const templateId of await ports.sql.listStaleMissTemplates()) {
    if (budget.left < SETUP_STATEMENTS + 1 + CREDIT_STATEMENTS) break
    // One template's failure, logged, leaves the rest to finish; the next run tries it again.
    try {
      await rescorePaintMisses(ports, templateId, budget, credited)
    } catch (error) {
      console.error(error)
    }
  }
  return credited
}
