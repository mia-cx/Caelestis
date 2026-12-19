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
import { chunkRows, IDS_PER_STATEMENT, MAX_IDS_PER_READ, tooManyIds } from '../../db/d1-limits.js'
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

/** A miss row whose every pixel was credited, kept until gc so its claim id stays readable. */
const EMPTIED = '[]'

/** The ladder's finest tier, where a credit with no row to join starts one. */
const FINEST_TIER = LADDER_RESOLUTIONS[0] ?? 60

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
  async applyPaintEvent(
    eventId: string,
    wplaceUserId: number,
    displayName: string,
    seenAt: Millis,
    accounting: PaintEventAccounting,
    misses: readonly PaintMiss[] = [],
  ): Promise<boolean> {
    const { painterBuckets } = accounting
    const claim = this.client
      .prepare(
        `INSERT INTO applied_events (event_id, wplace_user_id, seen_at_ms, accounting_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .bind(eventId, wplaceUserId, seenAt, JSON.stringify(accounting))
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
    // Several parts per statement keep a large paint inside D1's per-invocation query budget, and
    // a bounded payload keeps each bound value below its 2 MB limit. Each statement follows one
    // that changed rows exactly when the claim did, so all of them follow the claim.
    for (const group of groupBySize(misses, MISS_INSERT_BYTES))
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
             FROM ${this.syntax.jsonEach}
             WHERE ${this.syntax.previousChanged}`,
          )
          .bind(`[${group.join(',')}]`),
      )
    statements.push(
      this.client
        .prepare(upsertPainter(this.syntax.previousChanged))
        .bind(wplaceUserId, displayName, seenAt),
    )
    const results = await this.client.batch(statements)
    return Number(results[0]?.meta.changes) > 0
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

  async creditPaintMisses(credits: readonly MissCredit[]): Promise<number> {
    const [first] = credits
    if (first === undefined) return 0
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
      // Filled holes add a new placement, including when the original paint placed nothing.
      this.client
        .prepare(
          `INSERT INTO painter_telemetry_buckets (
             template_id, wplace_user_id, resolution, bucket_start_s, placed, correct, repairs
           )
           SELECT t.template_id, t.wplace_user_id, t.tier,
             t.occurred_at_s - t.occurred_at_s % t.tier, SUM(t.added), SUM(t.added), 0
           FROM (
             SELECT m.template_id, m.wplace_user_id, m.occurred_at_s, c.added,
               COALESCE(${shareTier}, (SELECT MIN(b.resolution) ${covering}), ?) AS tier
             FROM ${claimed} AND c.added > 0
           ) AS t
           WHERE t.added > 0
           GROUP BY t.template_id, t.wplace_user_id, t.tier,
             t.occurred_at_s - t.occurred_at_s % t.tier
           ON CONFLICT(template_id, wplace_user_id, resolution, bucket_start_s) DO UPDATE SET
             placed = painter_telemetry_buckets.placed + excluded.placed,
             correct = painter_telemetry_buckets.correct + excluded.correct`,
        )
        .bind(FINEST_TIER, json, templateId, claimId),
      this.client
        .prepare(
          `UPDATE painter_telemetry_buckets
           SET correct = ${least}(
             painter_telemetry_buckets.placed,
             painter_telemetry_buckets.correct + g.corrected
           )
           FROM (
             SELECT t.wplace_user_id AS painter, t.tier,
               t.occurred_at_s - t.occurred_at_s % t.tier AS bucket_start,
               SUM(t.corrected) AS corrected
             FROM (
               SELECT m.wplace_user_id, m.occurred_at_s, c.corrected, ${shareTier} AS tier
               FROM ${claimed} AND c.corrected > 0
             ) AS t
             WHERE t.tier IS NOT NULL
             GROUP BY t.wplace_user_id, t.tier, t.occurred_at_s - t.occurred_at_s % t.tier
           ) AS g
           WHERE painter_telemetry_buckets.template_id = ?
             AND painter_telemetry_buckets.wplace_user_id = g.painter
             AND painter_telemetry_buckets.resolution = g.tier
             AND painter_telemetry_buckets.bucket_start_s = g.bucket_start`,
        )
        .bind(json, templateId, claimId, templateId),
    ]
    const [claim] = await this.client.batch(statements)
    return credits.length - Number(claim?.meta.changes)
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
      // The picker counts only buckets wholly inside the progress window. A template can
      // inherit either bound from a folder or sibling, so retain detail across every such
      // boundary. Midnight bounds already align with every tier and cost no extra rows.
      const eligible = `resolution = ? AND bucket_start_s < ?
        AND ${start} NOT IN (
          SELECT boundary - boundary % ${edge.target} FROM (
            SELECT progress_start_seconds AS boundary FROM templates
            UNION ALL SELECT progress_end_seconds FROM templates
            UNION ALL SELECT progress_start_seconds FROM nodes
            UNION ALL SELECT progress_end_seconds FROM nodes
          ) AS bounds WHERE boundary % ${edge.target} <> 0
        )`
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
        // Exact reads can now see the painter rows that the upgrade had to supply.
        this.client
          .prepare(`DELETE FROM legacy_paint WHERE grid = 0 AND ${eligible}`)
          .bind(edge.target, cutoff),
      ]
    })
    await this.client.batch(statements)
  }

  // One JSON binding per id list keeps even 3,600 templates plus 50 painters under D1's cap.
  #ids() {
    return `SELECT ${this.syntax.jsonField('id', 'text')} FROM ${this.syntax.jsonEach}`
  }

  // A later correction can also be one of the successes another reporter already saw.
  // Bound each day or time bucket before adding it to a wider leaderboard total.
  #counts() {
    const { least } = this.syntax
    return `SUM(placed) AS placed,
      ${least}(SUM(placed), SUM(correct)) AS correct,
      ${least}(SUM(placed), SUM(correct), SUM(repairs)) AS repairs`
  }

  /** Sum every share on the requested grid, including a late row beside an unfolded finer one. */
  #history(query: BucketQuery, painters?: readonly number[]) {
    const ids = distinctIds(query.templateIds, 'readBuckets')
    const { resolution, fromSeconds, toSeconds } = query
    const painter = painters === undefined ? '' : ', wplace_user_id AS "wplaceUserId"'
    const filter =
      painters === undefined ? '' : `AND wplace_user_id IN (${painters.map(() => '?').join(', ')})`
    // History filters output starts, even when a finer row in the preceding cell is in range.
    return this.client
      .prepare(`
      SELECT template_id AS "templateId"${painter}, CAST(? AS BIGINT) AS resolution,
        bucket_start_s - bucket_start_s % CAST(? AS BIGINT) AS "bucketStart",
        ${this.#counts()}
      FROM paint_history
      WHERE template_id IN (${this.#ids()})
        AND resolution ${query.exact ? '=' : '<='} ?
        AND (grid IS NULL OR grid = ?${query.exact ? ' OR grid = 0' : ''})
        AND bucket_start_s >= ? AND bucket_start_s < ?
        ${filter}
      GROUP BY template_id${painters === undefined ? '' : ', wplace_user_id'}, "bucketStart"
      HAVING SUM(placed) > 0
    `)
      .bind(
        resolution,
        resolution,
        JSON.stringify(ids.map((id) => ({ id }))),
        resolution,
        resolution,
        query.exact ? fromSeconds : Math.ceil(fromSeconds / resolution) * resolution,
        toSeconds,
        ...(painters ?? []),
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
      WHERE bucket.placed > 0
      GROUP BY bucket.wplace_user_id
      ORDER BY correct DESC, placed DESC, bucket.wplace_user_id
      LIMIT ?
    `)
      .bind(JSON.stringify(windows), query.fromSeconds, limit)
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
    const filters = ['b.wplace_user_id >= 0']
    const bindings: (string | number)[] = []
    if (!query.includeUnpublished) filters.push('t.published_at IS NOT NULL')
    if (query.season !== undefined) {
      filters.push('t.season = ?')
      bindings.push(query.season)
    }
    if (query.templateIds !== undefined) {
      filters.push(`b.template_id IN (${this.#ids()})`)
      bindings.push(JSON.stringify([...new Set(query.templateIds)].map((id) => ({ id }))))
    }
    // Range endpoints constrain UTC midnights, including when a client sends a partial day.
    for (const [op, time] of [
      ['>=', query.fromSeconds],
      ['<', query.toSeconds],
    ] as const) {
      if (time === undefined) continue
      filters.push(`b.bucket_start_s ${op} ?`)
      bindings.push(Math.ceil(time / DAY_SECONDS) * DAY_SECONDS)
    }
    const day = `b.bucket_start_s - b.bucket_start_s % ${DAY_SECONDS}`
    return {
      bindings,
      sql: `SELECT b.template_id, b.wplace_user_id, ${day} AS day_s,
        ${this.#counts()}
      FROM paint_history AS b JOIN templates AS t ON t.id = b.template_id
      WHERE ${filters.join(' AND ')}
      GROUP BY b.template_id, b.wplace_user_id, ${day}
      HAVING SUM(b.placed) > 0`,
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
