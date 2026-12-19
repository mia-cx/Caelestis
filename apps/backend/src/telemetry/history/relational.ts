import {
  type ContributionDay,
  DAY_SECONDS,
  type LeaderboardEntry,
  type Millis,
  type Seconds,
  seconds,
} from '@caelestis/shared'
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { RelationalStore } from '../../adapters/relational-store.js'
import type { SqlStatement } from '../../adapters/sql-connection.js'
import {
  chunkRows,
  D1_MAX_BOUND_PARAMETERS,
  IDS_PER_STATEMENT,
  MAX_IDS_PER_READ,
  tooManyIds,
} from '../../db/d1-limits.js'
import { painterBucketCollection, painters, paintMisses, templates } from '../../db/schema.js'
import { foldCutoff, targetWindowStart } from '../decay.js'
import {
  compareBuckets,
  comparePainterBuckets,
  LADDER_RESOLUTIONS,
  type PainterTelemetryBucket,
  TELEMETRY_DECAY_EDGES,
  type TelemetryBucket,
} from './ladder.js'
import {
  assertValidContributionQuery,
  type BucketQuery,
  type ContributionQuery,
  CREDIT_BYTES_PER_CALL,
  CREDITS_PER_CALL,
  compareContributionDays,
  creditBytes,
  type HistoryStore,
  MAX_PAINTER_HISTORY_IDS,
  type MissCredit,
  type MissedPixel,
  type PaintEventAccounting,
  type PainterBucketQuery,
  type PainterTotalRow,
  type PainterTotalsQuery,
  type PaintMiss,
  painterLabel,
} from './store.js'

/** All tiers divide a UTC day, so a bucket belongs entirely to one side. */
const CUTOVER = '(SELECT since_s FROM paint_cutover WHERE id = 1)'

/** A miss row whose every pixel was credited, kept until gc so its claim id stays readable. */
const EMPTIED = '[]'

/** The ladder's finest tier, where a credit with no row to join starts one. */
const FINEST_TIER = LADDER_RESOLUTIONS[0] ?? 60

// The picker requires whole buckets. A template can inherit either bound from a folder
// or sibling. Ingest, folding and reads must keep detail across every such boundary.
const fitsProgressWindows = (start: string, tier: number) => `${start} NOT IN (
  SELECT boundary - boundary % ${tier} FROM (
    SELECT progress_start_seconds AS boundary FROM templates
    UNION ALL SELECT progress_end_seconds FROM templates
    UNION ALL SELECT progress_start_seconds FROM nodes
    UNION ALL SELECT progress_end_seconds FROM nodes
  ) AS bounds WHERE boundary % ${tier} <> 0
)`

/** JSON bound to one miss insert: about a dozen full rows, well under D1's 2 MB value limit. */
const MISS_INSERT_BYTES = 1_500_000

/** Each miss as JSON, grouped so no group's total passes `bytes`; a larger miss goes alone. */
const groupBySize = (misses: readonly PaintMiss[], bytes: number): string[][] => {
  const groups: string[][] = []
  let size = Number.POSITIVE_INFINITY
  for (const miss of misses) {
    const json = JSON.stringify({ ...miss, pixels: JSON.stringify(miss.pixels) })
    if (size + json.length > bytes) {
      groups.push([])
      size = 0
    }
    groups.at(-1)?.push(json)
    size += json.length
  }
  return groups
}

const distinctIds = <Id>(ids: readonly Id[], operation: string): Id[] => {
  const distinct = [...new Set(ids)]
  if (distinct.length > MAX_IDS_PER_READ) throw tooManyIds(distinct.length, operation)
  return distinct
}

/**
 * A painter's name and last sighting: the newer `seen_at_ms` wins. Binds id, name and time;
 * `guard` gates the write inside a batch.
 */
const upsertPainter = (
  guard: string,
) => `INSERT INTO painters (wplace_user_id, display_name, seen_at_ms)
  SELECT ?, ?, ?
  WHERE ${guard}
  ON CONFLICT(wplace_user_id) DO UPDATE SET
    display_name = excluded.display_name,
    seen_at_ms = excluded.seen_at_ms
  WHERE painters.seen_at_ms <= excluded.seen_at_ms`

/** PostgreSQL returns sums of bigint counters as decimal strings. */
const numericCounts = <T extends Pick<TelemetryBucket, 'placed' | 'correct' | 'repairs'>>(
  row: T,
) => ({
  ...row,
  placed: Number(row.placed),
  correct: Number(row.correct),
  repairs: Number(row.repairs),
})

export class RelationalHistoryStore extends RelationalStore implements HistoryStore {
  async paintResolution(at: Seconds, target: number): Promise<number> {
    if (target === FINEST_TIER) return target
    const choices = LADDER_RESOLUTIONS.filter(
      (tier) => tier > FINEST_TIER && tier <= target,
    ).reverse()
    const row = await this.client
      .prepare(`SELECT CASE
      ${choices.map((tier) => `WHEN ${fitsProgressWindows('?', tier)} THEN ${tier}`).join(' ')}
      ELSE ${FINEST_TIER} END AS tier`)
      .bind(...choices.map((tier) => at - (at % tier)))
      .first<{ tier: number }>()
    return row?.tier ?? FINEST_TIER
  }

  async applyPaintEvent(
    eventId: string,
    wplaceUserId: number,
    displayName: string,
    seenAt: Millis,
    accounting: PaintEventAccounting,
    misses: readonly PaintMiss[] = [],
  ): Promise<boolean> {
    const { jsonField, jsonEach, previousChanged } = this.syntax
    // A late report can still belong to an old UTC day. Frozen tiers cannot absorb a
    // new coarse row without hiding finer history. Join a covering row, else use a minute.
    const historical = new Map<string, number>()
    if (accounting.painterBuckets.length) {
      const { results } = await this.client
        .prepare(`
        SELECT p.template_id, COALESCE(MAX(b.resolution), ${FINEST_TIER}) AS tier
        FROM (
          SELECT ${jsonField('templateId', 'text')} AS template_id,
            ${jsonField('wplaceUserId')} AS painter,
            COALESCE(CAST(? AS BIGINT), ${jsonField('bucketStart')}) AS at_s
          FROM ${jsonEach}
        ) AS p LEFT JOIN painter_telemetry_buckets AS b
          ON b.template_id = p.template_id AND b.wplace_user_id = p.painter
          AND b.bucket_start_s <= p.at_s AND b.bucket_start_s + b.resolution > p.at_s
        WHERE p.at_s < ${CUTOVER}
        GROUP BY p.template_id
      `)
        .bind(accounting.occurredAt ?? null, JSON.stringify(accounting.painterBuckets))
        .all<{ template_id: string; tier: number }>()
      for (const row of results) historical.set(row.template_id, Number(row.tier))
    }
    const painterBuckets = accounting.painterBuckets.map((bucket) => {
      const resolution = historical.get(bucket.templateId)
      if (!resolution) return bucket
      const at = accounting.occurredAt ?? bucket.bucketStart
      return { ...bucket, resolution, bucketStart: seconds(at - (at % resolution)) }
    })
    const claim = this.client
      .prepare(
        `INSERT INTO applied_events (event_id, wplace_user_id, seen_at_ms, accounting_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .bind(eventId, wplaceUserId, seenAt, JSON.stringify({ ...accounting, painterBuckets }))
    const statements: SqlStatement[] = [claim]
    if (painterBuckets.length > 0) {
      statements.push(
        this.client
          .prepare(
            `INSERT INTO painter_telemetry_buckets (
               template_id, wplace_user_id, resolution, bucket_start_s, placed, correct, repairs
             )
             SELECT
               ${this.syntax.jsonField('templateId', 'text')},
               ${this.syntax.jsonField('wplaceUserId')},
               ${this.syntax.jsonField('resolution')},
               ${this.syntax.jsonField('bucketStart')},
               ${this.syntax.jsonField('placed')},
               ${this.syntax.jsonField('correct')},
               ${this.syntax.jsonField('repairs')}
             FROM ${this.syntax.jsonEach}
             WHERE ${this.syntax.previousChanged}
             ON CONFLICT(template_id, wplace_user_id, resolution, bucket_start_s) DO UPDATE SET
               placed = painter_telemetry_buckets.placed + excluded.placed,
               correct = painter_telemetry_buckets.correct + excluded.correct,
               repairs = painter_telemetry_buckets.repairs + excluded.repairs`,
          )
          .bind(JSON.stringify(painterBuckets)),
      )
    }
    if (historical.size) {
      const late = accounting.painterBuckets.filter((bucket) => historical.has(bucket.templateId))
      statements.push(
        ...this.#historicalWrites(
          `
        SELECT ${jsonField('templateId', 'text')} AS template_id,
          ${jsonField('wplaceUserId')} AS wplace_user_id,
          CAST(? AS TEXT) AS reported_with_token,
          COALESCE(CAST(? AS BIGINT), ${jsonField('bucketStart')}) AS occurred_at_s,
          ${jsonField('placed')} AS placed, ${jsonField('correct')} AS correct,
          ${jsonField('repairs')} AS repairs
        FROM ${jsonEach} WHERE ${previousChanged}
      `,
          [accounting.reporterTokenHash, accounting.occurredAt ?? null, JSON.stringify(late)],
        ),
      )
      misses = misses.map((miss) => ({
        ...miss,
        painterResolution: historical.get(miss.templateId) ?? miss.painterResolution,
      }))
    }
    // Several parts per statement keep a large paint inside D1's per-invocation query budget, and
    // a bounded payload keeps each bound value below its 2 MB limit. Each statement follows one
    // that changed rows exactly when the claim did, so all of them follow the claim.
    for (const groups of chunkRows(groupBySize(misses, MISS_INSERT_BYTES), D1_MAX_BOUND_PARAMETERS))
      statements.push(
        this.client
          .prepare(
            `INSERT INTO paint_misses (
               template_id, event_id, part, version_id, wplace_user_id, reported_with_token,
               occurred_at_s, painter_resolution, pixels
             )
             SELECT
               ${this.syntax.jsonField('templateId', 'text')},
               ${this.syntax.jsonField('eventId', 'text')},
               ${this.syntax.jsonField('part')},
               ${this.syntax.jsonField('versionId', 'text')},
               ${this.syntax.jsonField('wplaceUserId')},
               ${this.syntax.jsonField('reportedWithToken', 'text')},
               ${this.syntax.jsonField('occurredAt')},
               ${this.syntax.jsonField('painterResolution')},
               ${this.syntax.jsonField('pixels', 'text')}
             FROM (${groups.map(() => `SELECT value FROM ${jsonEach}`).join(' UNION ALL ')}) AS parts
             WHERE ${this.syntax.previousChanged}`,
          )
          .bind(...groups.map((group) => `[${group.join(',')}]`)),
      )
    statements.push(
      this.client
        .prepare(upsertPainter(this.syntax.previousChanged))
        .bind(wplaceUserId, displayName, seenAt),
    )
    const results = await this.client.batch(statements)
    return Number(results[0]?.meta.changes) > 0
  }

  /** Apply a late report or a rescore to both independent historical projections. */
  #historicalWrites(source: string, bindings: readonly unknown[]) {
    const { least } = this.syntax
    const day = `occurred_at_s - occurred_at_s % ${DAY_SECONDS}`
    return [
      // Credit the original reporter first. Another reporter may already have counted
      // the correction, so take the per-counter maxima only when reading.
      this.client
        .prepare(`
        WITH delta AS (
          SELECT template_id, wplace_user_id, ${day} AS day_s,
            MAX(reported_with_token) AS token, SUM(placed) AS placed,
            SUM(correct) AS correct, SUM(repairs) AS repairs
          FROM (${source}) AS credit WHERE occurred_at_s < ${CUTOVER}
          GROUP BY template_id, wplace_user_id, ${day}
        )
        INSERT INTO contributions (
          template_id, wplace_user_id, day_s, reported_with_token, reported_by_user_id,
          placed, correct, repairs
        )
        SELECT d.template_id, d.wplace_user_id, d.day_s, d.token, d.wplace_user_id,
          COALESCE(b.placed, 0) + d.placed,
          ${least}(COALESCE(b.placed, 0) + d.placed, COALESCE(b.correct, 0) + d.correct),
          COALESCE(b.repairs, 0) + d.repairs
        FROM delta AS d LEFT JOIN contributions AS b
          ON b.template_id = d.template_id AND b.wplace_user_id = d.wplace_user_id AND b.day_s = d.day_s
          AND b.reported_by_user_id = d.wplace_user_id
        WHERE COALESCE(b.placed, 0) + d.placed > 0
        ON CONFLICT(wplace_user_id, template_id, day_s, reported_by_user_id) DO UPDATE SET
          reported_with_token = excluded.reported_with_token, placed = excluded.placed,
          correct = excluded.correct, repairs = excluded.repairs
      `)
        .bind(...bindings),
      // A template's cumulative tiers can overlap. Each visible copy receives the
      // credit once. A filled hole with no covering row starts a minute.
      this.client
        .prepare(`
        WITH credits AS (
          SELECT c.*, COALESCE(b.resolution, ${FINEST_TIER}) AS tier,
            COALESCE(b.bucket_start_s, c.occurred_at_s - c.occurred_at_s % ${FINEST_TIER}) AS start_s,
            COALESCE(b.placed, 0) AS old_placed, COALESCE(b.correct, 0) AS old_correct,
            COALESCE(b.repairs, 0) AS old_repairs
          FROM (${source}) AS c LEFT JOIN telemetry_buckets AS b
            ON b.template_id = c.template_id AND b.bucket_start_s <= c.occurred_at_s
            AND b.bucket_start_s + b.resolution > c.occurred_at_s
          WHERE c.occurred_at_s < ${CUTOVER}
        )
        INSERT INTO telemetry_buckets (template_id, resolution, bucket_start_s, placed, correct, repairs)
        SELECT template_id, tier, start_s, old_placed + SUM(placed),
          ${least}(old_placed + SUM(placed), old_correct + SUM(correct)), old_repairs + SUM(repairs)
        FROM credits GROUP BY template_id, tier, start_s, old_placed, old_correct, old_repairs
        HAVING old_placed + SUM(placed) > 0
        ON CONFLICT(template_id, resolution, bucket_start_s) DO UPDATE SET
          placed = excluded.placed, correct = excluded.correct, repairs = excluded.repairs
      `)
        .bind(...bindings),
    ]
  }

  async rememberPainter(wplaceUserId: number, displayName: string, seenAt: Millis): Promise<void> {
    await this.client.prepare(upsertPainter('1 = 1')).bind(wplaceUserId, displayName, seenAt).run()
  }

  async readPaintMisses(
    templateId: string,
    versionId: string,
    limit: number,
  ): Promise<readonly PaintMiss[]> {
    const rows = await this.database
      .select()
      .from(paintMisses)
      .where(
        and(
          eq(paintMisses.templateId, templateId),
          ne(paintMisses.versionId, versionId),
          ne(paintMisses.pixels, EMPTIED),
        ),
      )
      .orderBy(asc(paintMisses.eventId), asc(paintMisses.part))
      .limit(limit)
    return rows.map((row) => ({
      templateId: row.templateId,
      eventId: row.eventId,
      part: row.part,
      versionId: row.versionId,
      wplaceUserId: row.wplaceUserId,
      reportedWithToken: row.reportedWithToken,
      occurredAt: seconds(row.occurredAtS),
      painterResolution: row.painterResolution,
      pixels: JSON.parse(row.pixels) as MissedPixel[],
    }))
  }

  async creditPaintMisses(
    credits: readonly MissCredit[],
  ): Promise<{ lost: number; credited: boolean }> {
    const [first] = credits
    if (first === undefined) return { lost: 0, credited: false }
    const bytes = credits.reduce((total, credit) => total + creditBytes(credit), 0)
    if (credits.length > CREDITS_PER_CALL || bytes > CREDIT_BYTES_PER_CALL)
      throw new Error(
        `creditPaintMisses takes at most ${CREDITS_PER_CALL} credits and ${CREDIT_BYTES_PER_CALL} bytes a call; received ${credits.length} and ${bytes}`,
      )
    const { templateId } = first.miss
    const { versionId } = first
    const claimId = crypto.randomUUID()
    const { jsonField, jsonEach, least } = this.syntax
    const json = JSON.stringify(
      credits.map(({ miss, corrected, added, remaining }) => ({
        eventId: miss.eventId,
        part: miss.part,
        read: JSON.stringify(miss.pixels),
        readVersion: miss.versionId,
        remaining: remaining.length === 0 ? EMPTIED : JSON.stringify(remaining),
        corrected,
        added,
      })),
    )
    const credit = `(
      SELECT
        ${jsonField('eventId', 'text')} AS event_id,
        ${jsonField('part')} AS part,
        ${jsonField('read', 'text')} AS read_pixels,
        ${jsonField('readVersion', 'text')} AS read_version,
        ${jsonField('remaining', 'text')} AS remaining,
        ${jsonField('corrected')} AS corrected,
        ${jsonField('added')} AS added
      FROM ${jsonEach}
    ) AS c`
    // The rows this call's claim took, with what each credit adds; binds the credits, template
    // and claim, in that order.
    const claimed = `paint_misses AS m
      JOIN ${credit} ON c.event_id = m.event_id AND c.part = m.part
      WHERE m.template_id = ? AND m.claim_id = ?`
    // The painter's rows covering the miss's paint.
    const covering = `FROM painter_telemetry_buckets AS b
      WHERE b.template_id = m.template_id AND b.wplace_user_id = m.wplace_user_id
        AND b.bucket_start_s <= m.occurred_at_s AND b.bucket_start_s + b.resolution > m.occurred_at_s`
    // Folds only ever move a painter's share to a coarser tier, so the finest row covering the paint
    // at or above the tier it landed at holds it now.
    const shareTier = `(SELECT MIN(b.resolution) ${covering} AND b.resolution >= m.painter_resolution)`
    const statements: SqlStatement[] = [
      // The claim: only rows exactly as they were read, only while this version is current.
      this.client
        .prepare(
          `UPDATE paint_misses SET pixels = c.remaining, version_id = ?, claim_id = ?
           FROM ${credit}
           WHERE paint_misses.template_id = ?
             AND paint_misses.event_id = c.event_id AND paint_misses.part = c.part
             AND paint_misses.pixels = c.read_pixels AND paint_misses.version_id = c.read_version
             AND EXISTS (
               SELECT 1 FROM templates
               WHERE templates.id = paint_misses.template_id
                 AND templates.current_version_id = ?
             )`,
        )
        .bind(versionId, claimId, json, templateId, versionId),
      // Persist only the parts this claim won. The same deltas drive the bucket writes
      // and remain attributable after the temporary miss rows have been collected.
      this.client
        .prepare(`
        INSERT INTO paint_rescores (
          claim_id, event_id, template_id, wplace_user_id, reported_with_token,
          occurred_at_s, resolution, added, corrected
        )
        SELECT m.claim_id, m.event_id, m.template_id, m.wplace_user_id, m.reported_with_token,
          m.occurred_at_s, COALESCE(${shareTier}, (SELECT MIN(b.resolution) ${covering}), ${FINEST_TIER}),
          SUM(c.added), SUM(c.corrected)
        FROM ${claimed} AND (c.added > 0 OR c.corrected > 0)
        GROUP BY m.claim_id, m.event_id, m.template_id, m.wplace_user_id, m.reported_with_token,
          m.occurred_at_s, m.painter_resolution
      `)
        .bind(json, templateId, claimId),
      this.client
        .prepare(`
        WITH delta AS (
          SELECT template_id, wplace_user_id, resolution,
            occurred_at_s - occurred_at_s % resolution AS bucket_start_s,
            SUM(added) AS added, SUM(corrected) AS corrected
          FROM paint_rescores WHERE claim_id = ?
          GROUP BY template_id, wplace_user_id, resolution, occurred_at_s - occurred_at_s % resolution
        )
        INSERT INTO painter_telemetry_buckets (
          template_id, wplace_user_id, resolution, bucket_start_s, placed, correct, repairs
        )
        SELECT d.template_id, d.wplace_user_id, d.resolution, d.bucket_start_s,
          COALESCE(b.placed, 0) + d.added,
          ${least}(COALESCE(b.placed, 0), COALESCE(b.correct, 0) + d.corrected) + d.added,
          COALESCE(b.repairs, 0)
        FROM delta AS d LEFT JOIN painter_telemetry_buckets AS b
          USING(template_id, wplace_user_id, resolution, bucket_start_s)
        WHERE b.placed IS NOT NULL OR d.added > 0
        ON CONFLICT(template_id, wplace_user_id, resolution, bucket_start_s) DO UPDATE SET
          placed = excluded.placed, correct = excluded.correct
      `)
        .bind(claimId),
      ...this.#historicalWrites(
        `
        SELECT template_id, wplace_user_id, reported_with_token, occurred_at_s,
          added AS placed, added + corrected AS correct, 0 AS repairs
        FROM paint_rescores WHERE claim_id = ?
      `,
        [claimId],
      ),
    ]
    const [claim, audit] = await this.client.batch(statements)
    return {
      lost: credits.length - Number(claim?.meta.changes),
      credited: Number(audit?.meta.changes) > 0,
    }
  }

  async listStaleMissTemplates(): Promise<readonly string[]> {
    const rows = await this.database
      .selectDistinct({ templateId: paintMisses.templateId })
      .from(paintMisses)
      .innerJoin(templates, eq(templates.id, paintMisses.templateId))
      .where(
        and(ne(paintMisses.versionId, templates.currentVersionId), ne(paintMisses.pixels, EMPTIED)),
      )
    return rows.map(({ templateId }) => templateId)
  }

  async prunePaintMisses(before: Seconds): Promise<void> {
    await this.client
      .prepare(
        `DELETE FROM paint_misses
         WHERE pixels = ?
           OR (occurred_at_s < ? AND EXISTS (
             SELECT 1 FROM templates
             WHERE templates.id = paint_misses.template_id
               AND templates.current_version_id = paint_misses.version_id
           ))`,
      )
      .bind(EMPTIED, before)
      .run()
  }

  async foldPaintHistory(now: Seconds): Promise<void> {
    // All four folds share a transaction and a single D1 archive fence. The
    // target may already contain late reports. Only source rows are removed.
    const statements = TELEMETRY_DECAY_EDGES.flatMap((edge) => {
      const cutoff = targetWindowStart(foldCutoff(edge, now), edge)
      const start = `bucket_start_s - bucket_start_s % ${edge.target}`
      // Historical tiers are frozen. Exact clients can still request each original grid.
      const eligible = `resolution = ? AND bucket_start_s < ? AND bucket_start_s >= ${CUTOVER}
        AND ${fitsProgressWindows(start, edge.target)}`
      return [
        this.client
          .prepare(`
          INSERT INTO painter_telemetry_buckets (
            template_id, wplace_user_id, resolution, bucket_start_s, placed, correct, repairs
          )
          SELECT template_id, wplace_user_id, ${edge.target}, ${start},
            SUM(placed), SUM(correct), SUM(repairs)
          FROM painter_telemetry_buckets WHERE ${eligible}
          GROUP BY template_id, wplace_user_id, ${start}
          ON CONFLICT(template_id, resolution, bucket_start_s, wplace_user_id) DO UPDATE SET
            placed = painter_telemetry_buckets.placed + excluded.placed,
            correct = painter_telemetry_buckets.correct + excluded.correct,
            repairs = painter_telemetry_buckets.repairs + excluded.repairs
        `)
          .bind(edge.source, cutoff),
        this.client
          .prepare(`DELETE FROM painter_telemetry_buckets WHERE ${eligible}`)
          .bind(edge.source, cutoff),
      ]
    })
    await this.client.batch(statements)
  }

  // One JSON binding per id list keeps even 3,600 templates plus 50 painters under D1's cap.
  #ids() {
    return `SELECT ${this.syntax.jsonField('id', 'text')} FROM ${this.syntax.jsonEach}`
  }

  /** Old adaptive reads kept only the coarsest visible row at each instant. New tiers add. */
  #history(query: BucketQuery, painters?: readonly number[]) {
    const ids = distinctIds(query.templateIds, 'readBuckets')
    const { resolution, fromSeconds, toSeconds, exact } = query
    const key = painters === undefined ? '' : ', wplace_user_id'
    const filter =
      painters === undefined ? '' : 'AND wplace_user_id IN (SELECT id FROM requested_painters)'
    const range = (storedTier: boolean) => `template_id IN (SELECT id FROM requested)
      AND resolution ${storedTier ? '=' : '<='} ?
      AND bucket_start_s >= ? AND bucket_start_s < ?`
    // Historical reads start on the grid. New pages select by stored start, like the
    // picker, and keep detail where grouping would move a bucket before the page.
    const gridStart = Math.ceil(fromSeconds / resolution) * resolution
    const cell = 'bucket_start_s - bucket_start_s % CAST(? AS BIGINT)'
    const historical = painters === undefined ? 'telemetry_buckets' : 'painter_telemetry_buckets'
    // Nested tiers are aligned. A preceding wider row covers a finer one exactly when
    // its end is past the finer start. Filter the source interval before coalescing.
    const covered = exact
      ? 'CAST(NULL AS BIGINT)'
      : `MAX(bucket_start_s + resolution) OVER (
      PARTITION BY template_id${key} ORDER BY bucket_start_s, resolution DESC
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    )`
    return this.client
      .prepare(`
      WITH requested(id) AS (${this.#ids()}),
      ${painters === undefined ? '' : `requested_painters(id) AS (SELECT ${this.syntax.jsonField('id')} FROM ${this.syntax.jsonEach}),`}
      buckets AS (
        SELECT template_id${key}, bucket_start_s, placed, correct, repairs, ${covered} AS covered_until,
          CAST(? AS BIGINT) AS tier
        FROM ${historical} WHERE ${range(!!exact)} AND bucket_start_s < ${CUTOVER} ${filter}
        UNION ALL
        SELECT template_id${key}, bucket_start_s, placed, correct, repairs, NULL,
          CASE WHEN bucket_start_s >= ? AND ${fitsProgressWindows(cell, resolution)}
            THEN CAST(? AS BIGINT) ELSE resolution END
        FROM painter_telemetry_buckets WHERE ${range(false)} AND bucket_start_s >= ${CUTOVER}
          AND placed > 0 ${filter}
      )
      SELECT template_id AS "templateId"${painters === undefined ? '' : ', wplace_user_id AS "wplaceUserId"'},
        tier AS resolution, bucket_start_s - bucket_start_s % tier AS "bucketStart",
        SUM(placed) AS placed, SUM(correct) AS correct, SUM(repairs) AS repairs
      FROM buckets WHERE covered_until IS NULL OR bucket_start_s >= covered_until
      GROUP BY template_id${key}, tier, "bucketStart"
    `)
      .bind(
        JSON.stringify(ids.map((id) => ({ id }))),
        ...(painters === undefined ? [] : [JSON.stringify(painters.map((id) => ({ id })))]),
        resolution,
        resolution,
        gridStart,
        toSeconds,
        gridStart,
        resolution,
        resolution,
        resolution,
        fromSeconds,
        toSeconds,
      )
  }

  async readBuckets(query: BucketQuery): Promise<readonly TelemetryBucket[]> {
    if (!query.templateIds.length) return []
    const { results } = await this.#history(query).all<TelemetryBucket>()
    return results.map(numericCounts).sort(compareBuckets)
  }

  async readPainterBuckets(query: PainterBucketQuery): Promise<readonly PainterTelemetryBucket[]> {
    const ids = [...new Set(query.wplaceUserIds)]
    if (ids.length > MAX_PAINTER_HISTORY_IDS) {
      throw new Error(
        `readPainterBuckets accepts at most ${MAX_PAINTER_HISTORY_IDS} painters per call; received ${ids.length}`,
      )
    }
    if (!query.templateIds.length || !ids.length) return []
    const { results } = await this.#history(query, ids).all<PainterTelemetryBucket>()
    return results.map(numericCounts).sort(comparePainterBuckets)
  }

  async readPainterNames(wplaceUserIds: readonly number[]): Promise<ReadonlyMap<number, string>> {
    const ids = distinctIds(wplaceUserIds, 'readPainterNames')
    const rows = []
    for (const chunk of chunkRows(ids, IDS_PER_STATEMENT)) {
      rows.push(
        ...(await this.database
          .select({ wplaceUserId: painters.wplaceUserId, displayName: painters.displayName })
          .from(painters)
          .where(inArray(painters.wplaceUserId, chunk))),
      )
    }
    return new Map(rows.map((row) => [row.wplaceUserId, row.displayName]))
  }

  async readPainterTotals(
    query: PainterTotalsQuery,
    limit: number,
  ): Promise<readonly PainterTotalRow[]> {
    if (query.templateIds.length === 0) return []
    const templateIds = distinctIds(query.templateIds, 'readPainterTotals')
    const earliestBucket = query.fromSeconds - Math.max(...LADDER_RESOLUTIONS) + 1
    const windows = templateIds.map((id) => {
      const window = query.windows.get(id)
      return {
        id,
        start: Math.max(earliestBucket, window?.start ?? 0),
        end: Math.min(query.toSeconds, window?.end ?? query.toSeconds),
        cap: window?.end ?? null,
      }
    })
    const field = this.syntax.jsonField
    const { results } = await this.client
      .prepare(`
      WITH template_windows AS (
        SELECT ${field('id', 'text')} AS template_id, ${field('start')} AS start_s,
          ${field('end')} AS end_s, ${field('cap')} AS cap_s
        FROM ${this.syntax.jsonEach}
      )
      SELECT bucket.wplace_user_id AS "wplaceUserId", sum(bucket.placed) AS placed,
        sum(bucket.correct) AS correct, sum(bucket.repairs) AS repairs
      FROM template_windows AS window_bounds
      JOIN painter_telemetry_buckets AS bucket ON bucket.template_id = window_bounds.template_id
        AND bucket.bucket_start_s >= window_bounds.start_s
        AND bucket.bucket_start_s < window_bounds.end_s
        AND bucket.bucket_start_s + bucket.resolution > ?
        AND (window_bounds.cap_s IS NULL OR bucket.bucket_start_s + bucket.resolution <= window_bounds.cap_s)
      WHERE bucket.bucket_start_s < ${CUTOVER} OR (bucket.placed > 0 AND bucket.bucket_start_s >= ?)
      GROUP BY bucket.wplace_user_id
      ORDER BY correct DESC, placed DESC, bucket.wplace_user_id
      LIMIT ?
    `)
      .bind(JSON.stringify(windows), query.fromSeconds, query.fromSeconds, limit)
      .all<PainterTotalRow>()
    return results.map(numericCounts)
  }

  async readPainterCollectionStart(): Promise<Seconds | null> {
    const [row] = await this.database
      .select({ sinceS: painterBucketCollection.sinceS })
      .from(painterBucketCollection)
      .where(eq(painterBucketCollection.id, 1))
      .limit(1)
    return row?.sinceS ?? null
  }

  /** Group once per painter, template and UTC day. Every tier divides a day exactly. */
  #days(query: ContributionQuery) {
    assertValidContributionQuery(query)
    const gate: string[] = []
    const bindings: (string | number)[] = []
    if (!query.includeUnpublished) gate.push('published_at IS NOT NULL')
    if (query.season !== undefined) {
      gate.push('season = ?')
      bindings.push(query.season)
    }
    const filters = gate.length
      ? [`b.template_id IN (SELECT id FROM templates WHERE ${gate.join(' AND ')})`]
      : []
    if (query.templateIds !== undefined) {
      filters.push(`b.template_id IN (${this.#ids()})`)
      bindings.push(JSON.stringify([...new Set(query.templateIds)].map((id) => ({ id }))))
    }
    // Both branches constrain UTC midnights, even for a partial day.
    const ranges: string[] = []
    for (const [op, time] of [
      ['>=', query.fromSeconds],
      ['<', query.toSeconds],
    ] as const) {
      if (time === undefined) continue
      ranges.push(`${op} ?`)
      bindings.push(Math.ceil(time / DAY_SECONDS) * DAY_SECONDS)
    }
    const where = (column: string) =>
      [...filters, ...ranges.map((range) => `b.${column} ${range}`)].join(' AND ')
    const day = `b.bucket_start_s - b.bucket_start_s % ${DAY_SECONDS}`
    return {
      bindings: [...bindings, ...bindings],
      sql: `SELECT b.template_id, b.wplace_user_id, b.day_s,
        MAX(placed) AS placed, MAX(correct) AS correct, MAX(repairs) AS repairs
      FROM contributions AS b WHERE ${where('day_s')} AND b.day_s < ${CUTOVER} AND b.placed > 0
      GROUP BY b.template_id, b.wplace_user_id, b.day_s
      UNION ALL
      SELECT b.template_id, b.wplace_user_id, ${day} AS day_s,
        SUM(placed), SUM(correct), SUM(repairs)
      FROM painter_telemetry_buckets AS b WHERE ${where('bucket_start_s')}
        AND b.bucket_start_s >= ${CUTOVER} AND b.placed > 0
      GROUP BY b.template_id, b.wplace_user_id, ${day}`,
    }
  }

  async readContributions(query: ContributionQuery): Promise<readonly ContributionDay[]> {
    const days = this.#days(query)
    const { results } = await this.client
      .prepare(`
      SELECT d.template_id AS "templateId", d.day_s AS day, d.wplace_user_id AS "wplaceUserId",
        p.display_name AS "displayName", d.placed, d.correct, d.repairs
      FROM (${days.sql}) AS d LEFT JOIN painters AS p ON p.wplace_user_id = d.wplace_user_id
    `)
      .bind(...days.bindings)
      .all<ContributionDay>()
    return results
      .map((row) => ({
        ...numericCounts(row),
        displayName: painterLabel(row.wplaceUserId, row.displayName),
      }))
      .sort(compareContributionDays)
  }

  async readLeaderboard(
    query: ContributionQuery,
    limit: number,
  ): Promise<readonly LeaderboardEntry[]> {
    const days = this.#days(query)
    const { results } = await this.client
      .prepare(`
      SELECT d.wplace_user_id AS "wplaceUserId", MAX(p.display_name) AS "displayName",
        SUM(d.placed) AS placed, SUM(d.correct) AS correct, SUM(d.repairs) AS repairs,
        COUNT(DISTINCT d.day_s) AS "activeDays", MAX(d.day_s) AS "lastDay"
      FROM (${days.sql}) AS d LEFT JOIN painters AS p ON p.wplace_user_id = d.wplace_user_id
      GROUP BY d.wplace_user_id
      ORDER BY correct DESC, placed DESC, d.wplace_user_id LIMIT ?
    `)
      .bind(...days.bindings, limit)
      .all<LeaderboardEntry>()
    return results.map((row) => ({
      ...numericCounts(row),
      displayName: painterLabel(row.wplaceUserId, row.displayName),
      activeDays: Number(row.activeDays),
      lastDay: seconds(Number(row.lastDay)),
    }))
  }
}
