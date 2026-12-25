import type {
  Millis,
  Seconds,
  ServerAssetContentType,
  TemplateSurfaceKind,
} from '@caelestis/shared'
import {
  MAX_NODE_PATH_LENGTH,
  SCOPES,
  TEMPLATE_SURFACE_KINDS,
  WORLD_PIXELS,
} from '@caelestis/shared'
import { sql } from 'drizzle-orm'
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import { LADDER_RESOLUTIONS } from '../telemetry/history/ladder.js'
import { TILE_HISTORY_RESOLUTIONS } from '../telemetry/tiles/ladder.js'
import { sha256Hex, surfaceCheck, tileCoordinate } from './checks.js'

/** A literal `(a, b, c)` list for a CHECK, so the constraint text names the ladder's own tiers. */
const inList = (values: readonly number[]) => sql.raw(`(${values.join(', ')})`)

/** Terminal claim identities, separate from rows that older binaries can read or expire. */
export const workRegionDeletions = sqliteTable('work_region_deletions', {
  id: text('id').primaryKey(),
})

/** Persistent painter claims on canvas regions. */
export const workRegions = sqliteTable(
  'work_regions',
  {
    id: text('id').primaryKey(),
    season: integer('season').notNull(),
    surfaceKind: text('surface_kind').$type<TemplateSurfaceKind>().notNull(),
    allianceId: integer('alliance_id'),
    templateId: text('template_id'),
    claimantUserId: integer('claimant_user_id').notNull(),
    claimantName: text('claimant_name').notNull(),
    tokenHash: text('token_hash'),
    expiresAt: integer('expires_at'),
    state: text('state').$type<'active' | 'withdrawn' | 'deleted'>().notNull().default('active'),
    shape: text('shape'),
    x: integer('x').notNull(),
    y: integer('y').notNull(),
    w: integer('w').notNull(),
    h: integer('h').notNull(),
    label: text('label').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('work_regions_expiry_idx').on(table.expiresAt),
    // Presence renews each connected owner's claims by credential and painter, across surfaces.
    index('work_regions_owner_idx').on(table.tokenHash, table.claimantUserId),
    index('work_regions_scope_idx').on(
      table.season,
      table.surfaceKind,
      table.allianceId,
      table.templateId,
    ),
  ],
)

/** Versioned coordination records; deleted artwork remains identifiable in activity snapshots. */
export const workItems = sqliteTable(
  'work_items',
  {
    id: text('id').primaryKey(),
    season: integer('season').notNull(),
    surfaceKind: text('surface_kind').notNull(),
    allianceId: integer('alliance_id'),
    revision: integer('revision').notNull(),
    mutationId: text('mutation_id').notNull(),
    data: text('data').notNull(),
  },
  (table) => [
    index('work_items_scope_idx').on(table.season, table.surfaceKind, table.allianceId),
    check('work_items_revision_check', sql`${table.revision} > 0`),
    check('work_items_data_check', sql`json_valid(${table.data})`),
  ],
)

/** Activity outlives folder and template deletion; its snapshots retain their original IDs. */
export const workActivity = sqliteTable(
  'work_activity',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => workItems.id),
    revision: integer('revision').notNull(),
    tokenHash: text('token_hash').notNull(),
    data: text('data').notNull(),
  },
  (table) => [
    uniqueIndex('work_activity_revision_idx').on(table.itemId, table.revision),
    check('work_activity_data_check', sql`json_valid(${table.data})`),
  ],
)

/** Operator overrides; null fields fall back to deployment configuration. */
export const serverSettings = sqliteTable(
  'server_settings',
  {
    id: integer('id').primaryKey(),
    name: text('name'),
    description: text('description'),
    discordInviteUrl: text('discord_invite_url'),
    homeCopy: text('home_copy'),
    logoText: text('logo_text'),
    logoBlobKey: text('logo_blob_key'),
    logoContentType: text('logo_content_type').$type<ServerAssetContentType>(),
    previewBlobKey: text('preview_blob_key'),
    previewContentType: text('preview_content_type').$type<ServerAssetContentType>(),
  },
  (table) => [check('server_settings_single_row_check', sql`${table.id} = 1`)],
)

/** Server-owned reusable labels. Names are normalized before crossing the storage boundary. */
export const tags = sqliteTable(
  'tags',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
  },
  (table) => [uniqueIndex('tags_name_key_unique').on(table.nameKey)],
)

/** Deleting a label or template removes only its assignments. */
export const templateTags = sqliteTable(
  'template_tags',
  {
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    templateId: text('template_id')
      .notNull()
      .references(() => templates.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.tagId, table.templateId] }),
    index('template_tags_template_idx').on(table.templateId),
  ],
)

/** Folder assignments share the template tag catalog and cascade only their links. */
export const nodeTags = sqliteTable(
  'node_tags',
  {
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    nodeId: text('node_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.tagId, table.nodeId] }),
    index('node_tags_node_idx').on(table.nodeId),
  ],
)

/** D1-owned rebuild metadata keeps season revisions monotonic if a projection object is lost. */
export const statusReadModelRevisions = sqliteTable(
  'status_read_model_revisions',
  {
    season: integer('season').primaryKey(),
    revision: integer('revision').notNull(),
    publicFingerprint: text('public_fingerprint').notNull(),
    adminFingerprint: text('admin_fingerprint').notNull(),
    fingerprintsDirty: integer('fingerprints_dirty', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    check(
      'status_read_model_revisions_values_check',
      sql`typeof(${table.season}) = 'integer' AND ${table.season} >= 0
        AND typeof(${table.revision}) = 'integer' AND ${table.revision} > 0
        AND length(${table.publicFingerprint}) = 64
        AND ${table.publicFingerprint} NOT GLOB '*[^0-9a-f]*'
        AND length(${table.adminFingerprint}) = 64
        AND ${table.adminFingerprint} NOT GLOB '*[^0-9a-f]*'
        AND typeof(${table.fingerprintsDirty}) = 'integer'
        AND ${table.fingerprintsDirty} IN (0, 1)`,
    ),
  ],
)

export const nodes = sqliteTable(
  'nodes',
  {
    id: text('id').primaryKey(),
    season: integer('season').notNull(),
    surfaceKind: text('surface_kind', { enum: TEMPLATE_SURFACE_KINDS }).notNull().default('world'),
    allianceId: integer('alliance_id'),
    parentId: text('parent_id').references((): AnySQLiteColumn => nodes.id),
    path: text('path').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    progressStart: integer('progress_start_seconds').$type<Seconds>(),
    progressEnd: integer('progress_end_seconds').$type<Seconds>(),
    /** Ephemeral claim tying a confirmed cascade snapshot to its atomic delete batch. */
    deleteToken: text('delete_token'),
    createdAtMs: integer('created_at_ms').$type<Millis>().notNull(),
  },
  // Within a season and drawing surface, path is the prefix-rollup key and subtree-rewrite key. Two
  // nodes sharing one path make a rollup attribute one group's templates to another, and make the
  // documented prefix-matched subtree move rewrite both subtrees when either one is renamed.
  // Lowercase, because SQLite's LIKE is ASCII-case-insensitive: with both /Canada and /canada stored,
  // a subtree move matched on `<old>/` rewrites the other one's descendants too.
  //
  // That asymmetry constrains how the move is written. LIKE selects case-insensitively, so it picks
  // up a `/CANADA/x` descendant of `/canada` — and SQLite's `replace()` is byte-exact, so rewriting
  // with it leaves that row pointing at a prefix that no longer exists. The move has to rebuild the
  // path from its length: `<new> || substr(path, length(<old>) + 1)`.
  (table) => [
    uniqueIndex('nodes_world_path_idx')
      .on(table.season, sql`lower(${table.path})`)
      .where(sql`${table.surfaceKind} = 'world'`),
    uniqueIndex('nodes_alliance_surface_path_idx')
      .on(table.season, table.surfaceKind, table.allianceId, sql`lower(${table.path})`)
      .where(sql`${table.surfaceKind} <> 'world'`),
    check('nodes_surface_check', surfaceCheck(table.surfaceKind, table.allianceId)),
    // The wire's NodePath states this shape but validates only the manifest *response*, so this
    // CHECK is what holds every write to it.
    //
    // `%` and `_` are LIKE metacharacters and this is the subtree-rewrite key, so `/canada%`
    // expands the move's prefix to `/canada%/` and captures every sibling subtree
    // starting with "canada"; `/%` captures the whole tree. The structural rules come with them: a
    // path is absolute, has no empty segment, and does not end in a slash, or the prefix rollup and
    // the move disagree about where a subtree begins.
    //
    // GLOB rather than LIKE because GLOB is case-sensitive and takes character classes; the
    // charset itself stays on the wire, where a pattern can express it.
    check(
      'nodes_path_check',
      sql`${table.path} GLOB '/*' AND ${table.path} NOT GLOB '*[%_]*'
        AND ${table.path} NOT GLOB '*/' AND ${table.path} NOT GLOB '*//*'
        AND length(${table.path}) BETWEEN 2 AND ${sql.raw(String(MAX_NODE_PATH_LENGTH))}`,
    ),
    // The wire derives acyclicity from the path rule, which is likewise response-only. A self-parent
    // satisfies the foreign key, hangs any recursive ancestor walk, and makes the manifest
    // undecodable for every client. Only the one-step case is expressible here; a longer cycle needs
    // the path rule above, which the wire enforces on the way out.
    check(
      'nodes_parent_not_self_check',
      sql`${table.parentId} IS NULL OR ${table.parentId} <> ${table.id}`,
    ),
  ],
)
export const templateVersions = sqliteTable(
  'template_versions',
  {
    id: text('id').primaryKey(),
    templateId: text('template_id')
      .notNull()
      .references((): AnySQLiteColumn => templates.id),
    createdAtMs: integer('created_at_ms').$type<Millis>().notNull(),
    /** Who uploaded this version — token digest and wplace account, as everywhere else. */
    createdWithToken: text('created_with_token').notNull(),
    createdByUserId: integer('created_by_user_id'),
    minX: integer('min_x').notNull(),
    minY: integer('min_y').notNull(),
    maxX: integer('max_x').notNull(),
    maxY: integer('max_y').notNull(),
    totalPixels: integer('total_pixels').notNull(),
    colourTotalsJson: text('colour_totals_json'),
    boundsNorth: real('bounds_north'),
    boundsSouth: real('bounds_south'),
    boundsWest: real('bounds_west'),
    boundsEast: real('bounds_east'),
    /**
     * Authoring inputs behind this version's chunks: the original PNG in the `sources` blob
     * namespace and its canonical processing recipe. Both null for processed-only uploads.
     */
    sourceHash: text('source_hash'),
    recipeJson: text('recipe_json'),
  },
  (table) => [
    unique('template_versions_id_template_idx').on(table.id, table.templateId),
    // An author record outlives the credential it names, so the digest is constrained and its
    // existence is not.
    check(
      'template_versions_created_with_token_check',
      sql`${sha256Hex(table.createdWithToken)}
        AND (${table.createdByUserId} IS NULL
          OR (typeof(${table.createdByUserId}) = 'integer' AND ${table.createdByUserId} >= 0))`,
    ),

    check(
      'template_versions_bounds_all_or_none_check',
      sql`(${table.boundsNorth} IS NULL AND ${table.boundsSouth} IS NULL AND ${table.boundsWest} IS NULL AND ${table.boundsEast} IS NULL) OR (${table.boundsNorth} IS NOT NULL AND ${table.boundsSouth} IS NOT NULL AND ${table.boundsWest} IS NOT NULL AND ${table.boundsEast} IS NOT NULL)`,
    ),
    check(
      'template_versions_pixel_bounds_check',
      // The table is shared by world coordinates and the centred alliance HQ. SQLite CHECKs cannot
      // consult the parent template's surface, so this is the safe outer envelope; the store
      // validates the exact surface-specific bounds before insertion. World x may wrap through zero,
      // hence min_x > max_x remains legal here, while y never wraps.
      sql`typeof(${table.minX}) = 'integer' AND typeof(${table.minY}) = 'integer'
        AND typeof(${table.maxX}) = 'integer' AND typeof(${table.maxY}) = 'integer'
        AND typeof(${table.totalPixels}) = 'integer'
        AND ${table.minX} BETWEEN -1000 AND ${sql.raw(String(WORLD_PIXELS - 1))}
        AND ${table.minY} BETWEEN -1000 AND ${sql.raw(String(WORLD_PIXELS - 1))}
        AND ${table.maxX} BETWEEN -999 AND ${sql.raw(String(WORLD_PIXELS))}
        AND ${table.maxY} BETWEEN -999 AND ${sql.raw(String(WORLD_PIXELS))}
        AND ${table.minX} <> ${table.maxX}
        AND ${table.minY} < ${table.maxY}
        AND ${table.totalPixels} >= 0`,
    ),
    check(
      'template_versions_bounds_range_check',
      sql`${table.boundsNorth} IS NULL OR (${table.boundsNorth} BETWEEN -90 AND 90 AND ${table.boundsSouth} BETWEEN -90 AND 90 AND ${table.boundsWest} BETWEEN -180 AND 180 AND ${table.boundsEast} BETWEEN -180 AND 180 AND ${table.boundsNorth} > ${table.boundsSouth})`,
    ),
  ],
)

export const templates = sqliteTable(
  'templates',
  {
    id: text('id').primaryKey(),
    season: integer('season').notNull(),
    surfaceKind: text('surface_kind', { enum: TEMPLATE_SURFACE_KINDS }).notNull().default('world'),
    allianceId: integer('alliance_id'),
    nodeId: text('node_id').references(() => nodes.id),
    name: text('name').notNull(),
    currentVersionId: text('current_version_id'),
    publishedAt: integer('published_at').$type<Millis>(),
    /**
     * When an administrator froze this template's timelapse, or null while it is live.
     *
     * A finished artwork's history is an archive, not a cache. The decay sweeper must exempt
     * `tile_history` rows on a frozen template's tiles and their one-tile ring at or before this
     * instant, or before the finish of a template finished later. Finishing keeps an earlier freeze.
     */
    timelapseFrozenAt: integer('timelapse_frozen_at_ms').$type<Millis>(),
    /** When an administrator marked this artwork complete, or null while work is live. */
    finishedAt: integer('finished_at_ms').$type<Millis>(),
    progressStart: integer('progress_start_seconds').$type<Seconds>(),
    progressEnd: integer('progress_end_seconds').$type<Seconds>(),
    /**
     * Who created this template.
     *
     * The digest is always recorded: the bootstrap operator has no `access_tokens` row, but it is
     * still a real credential set from the environment, so it is hashed like any other and stored
     * like any other. There is no creation without a credential behind it.
     *
     * The account is nullable where the reporter columns' is not, and the asymmetry is the point:
     * quorum counts distinct accounts, so a report without one is meaningless, while authorship only
     * has to name the credential that acted. An admin uploading through a server-side route presents
     * a token and no wplace session.
     *
     * **An upload from the userscript must carry the account.** The schema cannot tell which client
     * called, so that is an obligation on any route a userscript uploads through. `template_versions`
     * records the same pair per upload; this one names who created the template itself.
     */
    createdWithToken: text('created_with_token').notNull(),
    createdByUserId: integer('created_by_user_id'),
    createdAtMs: integer('created_at_ms').$type<Millis>().notNull(),
    /** Changes on every metadata or version mutation so manifest clients can invalidate caches. */
    updatedAtMs: integer('updated_at_ms').$type<Millis>().notNull(),
  },
  // The version this template currently serves has to be one of *its own* versions. A reference to
  // template_versions(id) alone would let one template point at another's, and the manifest reads
  // bounds and chunks through current_version_id, so it would serve that template's geometry under
  // its own identity — wrong pixels on the canvas and another template's progress denominator.
  //
  // Expressed as a composite key against (id, template_id), which is why template_versions carries
  // a unique index on that pair: SQLite requires a foreign key's parent columns to be unique.
  (table) => [
    check('templates_surface_check', surfaceCheck(table.surfaceKind, table.allianceId)),
    index('templates_surface_idx').on(table.season, table.surfaceKind, table.allianceId),
    // An author record outlives the credential it names, so the digest is constrained and its
    // existence is not.
    check(
      'templates_created_with_token_check',
      sql`${sha256Hex(table.createdWithToken)}
        AND (${table.createdByUserId} IS NULL
          OR (typeof(${table.createdByUserId}) = 'integer' AND ${table.createdByUserId} >= 0))`,
    ),
    foreignKey({
      columns: [table.currentVersionId, table.id],
      foreignColumns: [templateVersions.id, templateVersions.templateId],
      name: 'templates_current_version_fk',
    }),
  ],
)

export const versionTiles = sqliteTable(
  'version_tiles',
  {
    versionId: text('version_id')
      .notNull()
      .references(() => templateVersions.id),
    tileX: integer('tile_x').notNull(),
    tileY: integer('tile_y').notNull(),
    hash: text('hash').notNull(),
  },
  (table) => [
    check('version_tiles_hash_check', sha256Hex(table.hash)),
    check(
      'version_tiles_coordinate_check',
      // Alliance HQ uses the same 1,000px chunk grid centred on zero, so its western/northern half
      // is chunk -1. The store still validates exact per-surface ranges before this outer envelope.
      tileCoordinate(table.tileX, table.tileY, -1),
    ),
    primaryKey({ columns: [table.versionId, table.tileX, table.tileY] }),
    index('version_tiles_tile_idx').on(table.tileX, table.tileY),
    // A chunk read checks that some published template names its hash.
    index('version_tiles_hash_idx').on(table.hash),
  ],
)

export const accessTokens = sqliteTable(
  'access_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    label: text('label').notNull(),
    scope: text('scope', { enum: SCOPES }).notNull(),
    createdWithToken: text('created_with_token').notNull(),
    createdAtMs: integer('created_at_ms').$type<Millis>().notNull(),
    /**
     * The hash of the one-use invite an event runner was minted as. While it equals `token_hash`
     * the row is that invite, which authenticates only the exchange that gives it a fresh token of
     * the same label, so the secret an organiser shares never becomes the one a browser keeps. The
     * exchange rotates `token_hash` and leaves this, so a revoke by the hash an admin saw before
     * the exchange still finds the runner.
     */
    inviteHash: text('invite_hash'),
    /**
     * Set when a revoke begins. The row stops authenticating at once but stays until the token's
     * live sessions are closed, so a retry by either hash still finds the credential to close.
     */
    revoked: integer('revoked', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    check(
      'access_tokens_scope_check',
      sql`${table.scope} IN ('read', 'report', 'event_runner', 'admin')`,
    ),
    // Only backend 1.6.0 minted invites, all event runners. Both checks keep `event_runner` for
    // tokens minted then, until #984 drops the scope.
    check(
      'access_tokens_invite_check',
      sql`${table.inviteHash} IS NULL OR ${table.scope} = 'event_runner'`,
    ),
    check('access_tokens_revoked_check', sql`${table.revoked} IN (0, 1)`),
  ],
)

/**
 * Painters an administrator banned from the whole server: a Wplace account and every browser it
 * connected from when banned, so neither joins presence in any room or season again.
 */
export const presenceBans = sqliteTable('presence_bans', {
  wplaceUserId: integer('wplace_user_id').primaryKey(),
  /** Their Wplace name when banned. */
  displayName: text('display_name').notNull(),
  bannedAtMs: integer('banned_at_ms').$type<Millis>().notNull(),
  /** The banned browsers' `browserHash`es, as a JSON array. */
  browsers: text('browsers').notNull(),
})

/** Template pace before the cutover. Older cumulative rows can overlap finer tiers. */
export const telemetryBuckets = sqliteTable(
  'telemetry_buckets',
  {
    templateId: text('template_id').notNull(),
    resolution: integer('resolution').notNull(),
    bucketStartS: integer('bucket_start_s').$type<Seconds>().notNull(),
    placed: integer('placed').notNull(),
    correct: integer('correct').notNull(),
    repairs: integer('repairs').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.templateId, table.resolution, table.bucketStartS] }),
    check(
      'telemetry_buckets_resolution_check',
      sql`${table.resolution} IN ${inList(LADDER_RESOLUTIONS)}`,
    ),
    // A bucket start is the floor of an event time to its resolution, so it is always a
    // non-negative multiple of it. Without this, {resolution: 60, bucketStart: 61} persists as a row
    // no reader can align with any other tier of the ladder, and the decay fold silently produces
    // overlapping buckets.
    //
    // The typeof guard carries the rest of the clause. `%` casts to integer before dividing, so
    // 60.5 reads as 60 and clears the alignment test on its own — and INTEGER is an affinity, so
    // 60.5 stays REAL. `(t, 60, 60)` and `(t, 60, 60.5)` would then be two primary keys for one
    // minute, which every reader that sums the tier double-counts. The sign clause is separate
    // because a negative multiple aligns perfectly and is still not a time.
    check(
      'telemetry_buckets_alignment_check',
      sql`typeof(${table.bucketStartS}) = 'integer' AND ${table.bucketStartS} >= 0
        AND ${table.bucketStartS} % ${table.resolution} = 0`,
    ),
    // SQLite INTEGER is an affinity, not a type, so without this `placed = -5`, `correct = 'oops'`
    // and `repairs = 0.5` would persist. isValidCounterDelta refuses them first; this holds every
    // other writer to the same rule.
    //
    // Only `repairs >= 0` is stated. `repairs <= correct <= placed` carries the sign to the other
    // two, so a bound on either would be unreachable and no test could pin it.
    check(
      'telemetry_buckets_counter_check',
      sql`typeof(${table.placed}) = 'integer' AND typeof(${table.correct}) = 'integer'
        AND typeof(${table.repairs}) = 'integer'
        AND ${table.repairs} >= 0
        AND ${table.repairs} <= ${table.correct} AND ${table.correct} <= ${table.placed}`,
    ),
  ],
)

/**
 * The sole source of paint counters from the cutover onwards. Each event and each later credit adds to the original painter and
 * window. A fold adds its sources to the next tier and removes them in the same transaction.
 */
export const painterTelemetryBuckets = sqliteTable(
  'painter_telemetry_buckets',
  {
    templateId: text('template_id').notNull(),
    wplaceUserId: integer('wplace_user_id').notNull(),
    resolution: integer('resolution').notNull(),
    bucketStartS: integer('bucket_start_s').$type<Seconds>().notNull(),
    placed: integer('placed').notNull(),
    correct: integer('correct').notNull(),
    repairs: integer('repairs').notNull(),
  },
  (table) => [
    // The hourly fold finds expired windows across every template.
    index('painter_buckets_fold_idx').on(table.resolution, table.bucketStartS),
    primaryKey({
      columns: [table.templateId, table.resolution, table.bucketStartS, table.wplaceUserId],
    }),
    check(
      'painter_telemetry_buckets_resolution_check',
      sql`${table.resolution} IN ${inList(LADDER_RESOLUTIONS)}`,
    ),
    check(
      'painter_telemetry_buckets_alignment_check',
      sql`typeof(${table.bucketStartS}) = 'integer' AND ${table.bucketStartS} >= 0
        AND ${table.bucketStartS} % ${table.resolution} = 0`,
    ),
    // wplace_user_id is reporter-supplied, so it gets the same type guard `contributions` gives it.
    check(
      'painter_telemetry_buckets_counter_check',
      sql`typeof(${table.wplaceUserId}) = 'integer' AND ${table.wplaceUserId} >= 0
        AND typeof(${table.placed}) = 'integer' AND typeof(${table.correct}) = 'integer'
        AND typeof(${table.repairs}) = 'integer'
        AND ${table.repairs} >= 0
        AND ${table.repairs} <= ${table.correct} AND ${table.correct} <= ${table.placed}`,
    ),
  ],
)

/**
 * When this deployment began keeping painter buckets. The table above starts empty and older
 * `applied_events` carry no painter share to backfill, so a history read must not advertise the
 * time before this row as covered: nobody was silent then, nobody was counted. One row, written by
 * the migration that created the table.
 */
export const painterBucketCollection = sqliteTable(
  'painter_bucket_collection',
  {
    id: integer('id').primaryKey(),
    sinceS: integer('since_s').$type<Seconds>().notNull(),
  },
  (table) => [check('painter_bucket_collection_single_row_check', sql`${table.id} = 1`)],
)

/** First UTC day whose five dashboard reads all come from painter buckets. */
export const paintCutover = sqliteTable(
  'paint_cutover',
  {
    id: integer('id').primaryKey(),
    sinceS: integer('since_s').$type<Seconds>().notNull(),
  },
  (table) => [
    check('paint_cutover_single_row_check', sql`${table.id} = 1`),
    check('paint_cutover_day_check', sql`${table.sinceS} >= 0 AND ${table.sinceS} % 86400 = 0`),
  ],
)

/**
 * The rescore part of an applied event's audit trail. A claim can cover several parts of
 * the same event. Keep the credited bucket and deltas even after gc removes its misses.
 */
export const paintRescores = sqliteTable(
  'paint_rescores',
  {
    claimId: text('claim_id').notNull(),
    eventId: text('event_id').notNull(),
    templateId: text('template_id')
      .notNull()
      .references(() => templates.id, { onDelete: 'cascade' }),
    wplaceUserId: integer('wplace_user_id').notNull(),
    reportedWithToken: text('reported_with_token').notNull(),
    occurredAtS: integer('occurred_at_s').$type<Seconds>().notNull(),
    resolution: integer('resolution').notNull(),
    added: integer('added').notNull(),
    corrected: integer('corrected').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.claimId, table.eventId] }),
    index('paint_rescores_event_idx').on(table.eventId),
  ],
)

/** Daily reporter records supply pre-cutover contributions and leaderboards. */
export const contributions = sqliteTable(
  'contributions',
  {
    wplaceUserId: integer('wplace_user_id').notNull(),
    templateId: text('template_id')
      .notNull()
      .references(() => templates.id),
    dayS: integer('day_s').$type<Seconds>().notNull(),
    /**
     * Which token reported this. `wplace_user_id` is attacker-supplied and nothing binds it to the
     * authenticated caller, so a report-scope holder could attribute fabricated work to any other
     * painter; this column makes that attributable and reversible.
     *
     * **`reported_by_user_id` is the key component, not this column, so
     * `(wplace_user_id, template_id, day_s)` is not unique.** On a self-hosted alliance server every
     * member reports, so two members reporting the same painter's day is the normal case, not an
     * attack. A rollup written as `SUM(placed) ... GROUP BY wplace_user_id` therefore multiplies
     * that painter's credit by the number of reporters. Rollups must reduce to one row per
     * (user, template, day) first — take the maximum, since a reporter that saw less of the day
     * cannot disprove one that saw more. Reduce on the account, which is what the key separates.
     *
     * Being out of the key costs this column something worth stating: an upsert from the same
     * account rewrites it, so it names the last credential to report a day rather than every one
     * that did. Tracing a leaked token through what it wrote is best-effort here; an append-only
     * log is what that would need, and it belongs with the route that writes it.
     */
    reportedWithToken: text('reported_with_token').notNull(),
    /**
     * The wplace `/me` id of the account running the reporting client, for the same reason
     * `tile_history` carries one: a token is not a client. Keyed by token, one token shared across
     * an alliance's members would make them a single reporter, and the max-per-reporter rollup
     * would keep one member's view and discard the rest.
     */
    reportedByUserId: integer('reported_by_user_id').notNull(),
    placed: integer('placed').notNull(),
    correct: integer('correct').notNull(),
    repairs: integer('repairs').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.wplaceUserId, table.templateId, table.dayS, table.reportedByUserId],
    }),
    // Dashboards and leaderboards read by template and day range; the key leads with the painter.
    index('contributions_template_day_idx').on(table.templateId, table.dayS),
    check('contributions_reported_with_token_check', sha256Hex(table.reportedWithToken)),
    check(
      'contributions_counter_check',
      // day_s is a day bucket, so it is a UTC midnight — the floor of a report time to 86400.
      // Unaligned, 1 and 2 are two primary keys for one day, and a leaderboard rollup grouped by
      // day splits one painter's work across both.
      // wplace_user_id is attacker-supplied. INTEGER affinity converts '1' but leaves 1.5 and 'abc'
      // alone, so without the typeof guard one report token could mint unbounded "painters" at 1.5,
      // 1.25, 1.125, each a separate person to `GROUP BY wplace_user_id` and to the reduce-then-max
      // rollup documented above.
      sql`typeof(${table.wplaceUserId}) = 'integer' AND ${table.wplaceUserId} >= 0
        AND typeof(${table.reportedByUserId}) = 'integer' AND ${table.reportedByUserId} >= 0
        AND typeof(${table.dayS}) = 'integer' AND ${table.dayS} >= 0
        AND ${table.dayS} % 86400 = 0
        AND typeof(${table.placed}) = 'integer' AND typeof(${table.correct}) = 'integer'
        AND typeof(${table.repairs}) = 'integer'
        AND ${table.repairs} >= 0
        AND ${table.repairs} <= ${table.correct} AND ${table.correct} <= ${table.placed}`,
    ),
  ],
)

/**
 * Pixels a paint report put inside a template's bounds that the version it was scored against did
 * not credit: a wrong colour on the artwork, or any colour on a transparent hole in it. Painters
 * often paint a new design first and update the template to it afterwards, so every new version
 * rescores these and credits the pixels it wants to the original painter, day and painter bucket.
 * Credited pixels leave the row, and an emptied row waits for gc; the rest wait for a later version,
 * for `PAINT_MISS_RETENTION_SECONDS`. Earlier versions' counts are never rewritten, only added to.
 */
export const paintMisses = sqliteTable(
  'paint_misses',
  {
    templateId: text('template_id')
      .notNull()
      .references(() => templates.id, { onDelete: 'cascade' }),
    eventId: text('event_id').notNull(),
    /** One paint's pixels split across rows, so no row outgrows D1's 2 MB value limit. */
    part: integer('part').notNull(),
    /** The version these pixels were last scored against; a newer current version owes a rescore. */
    versionId: text('version_id').notNull(),
    /** The account that painted and reported these pixels. */
    wplaceUserId: integer('wplace_user_id').notNull(),
    reportedWithToken: text('reported_with_token').notNull(),
    occurredAtS: integer('occurred_at_s').$type<Seconds>().notNull(),
    /** The painter-bucket tier the paint's share landed at, where a credit looks for it first. */
    painterResolution: integer('painter_resolution').notNull(),
    /**
     * JSON `[tileX, tileY, x, y, paletteIndex, placed][]`: each pixel's tile, its place in it, its
     * colour, and 1 when the paint already counted it as placed (a wrong colour) or 0 (a hole).
     */
    pixels: text('pixels').notNull(),
    /**
     * The rescore batch that last claimed this row. Its credit statements add exactly the rows it
     * claimed, so a concurrent rescore of the same version never credits a row twice.
     */
    claimId: text('claim_id'),
  },
  (table) => [
    primaryKey({ columns: [table.templateId, table.eventId, table.part] }),
    index('paint_misses_occurred_at_idx').on(table.occurredAtS),
  ],
)

/** The event claim lives as long as the credit it protects. */
export const appliedEvents = sqliteTable(
  'applied_events',
  {
    eventId: text('event_id').primaryKey(),
    wplaceUserId: integer('wplace_user_id').notNull(),
    seenAtMs: integer('seen_at_ms').$type<Millis>().notNull(),
    // The reporter and original bucket deltas let administrators trace and reverse a report.
    accountingJson: text('accounting_json'),
  },
  (table) => [
    index('applied_events_seen_at_idx').on(table.seenAtMs),
    // The guard `contributions` carries. INTEGER affinity converts '1' and leaves 1.5 and 'abc'
    // alone, so a replay check reading `wplace_user_id = 1` would never match a row stored as 1.5 —
    // and this is the first write of every ingest request.
    check(
      'applied_events_user_check',
      sql`typeof(${table.wplaceUserId}) = 'integer' AND ${table.wplaceUserId} >= 0`,
    ),
  ],
)

export const painters = sqliteTable('painters', {
  wplaceUserId: integer('wplace_user_id').primaryKey(),
  displayName: text('display_name').notNull(),
  seenAtMs: integer('seen_at_ms').$type<Millis>().notNull(),
})

/**
 * Where each Wplace account connected presence from, for moderators looking for one person
 * behind several accounts: one row per account, browser and network, upserted on every connect.
 * The IP is never stored, only its HMAC under the `ip` server secret. The gc job deletes rows
 * nobody has connected from for 30 days.
 */
export const accountDevices = sqliteTable(
  'account_devices',
  {
    wplaceUserId: integer('wplace_user_id').notNull(),
    /** The browser's client id hashed without its credential, as presence's `browserHash`. */
    browserHash: text('browser_hash').notNull(),
    /** HMAC-SHA256 of the client IP; empty when the host could not tell the IP. */
    ipHash: text('ip_hash').notNull(),
    displayName: text('display_name').notNull(),
    userAgent: text('user_agent'),
    acceptLanguage: text('accept_language'),
    secChUa: text('sec_ch_ua'),
    secChUaPlatform: text('sec_ch_ua_platform'),
    secChUaMobile: text('sec_ch_ua_mobile'),
    firstSeenMs: integer('first_seen_ms').$type<Millis>().notNull(),
    lastSeenMs: integer('last_seen_ms').$type<Millis>().notNull(),
    connections: integer('connections').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.wplaceUserId, table.browserHash, table.ipHash] }),
    index('account_devices_last_seen_idx').on(table.lastSeenMs),
  ],
)

/** Secrets this server makes for itself on first use and never exports, by name. */
export const serverSecrets = sqliteTable('server_secrets', {
  name: text('name').primaryKey(),
  value: text('value').notNull(),
})

export const tileHistory = sqliteTable(
  'tile_history',
  {
    season: integer('season').notNull(),
    tileX: integer('tile_x').notNull(),
    tileY: integer('tile_y').notNull(),
    resolutionS: integer('resolution_s').$type<Seconds>().notNull(),
    bucketStartS: integer('bucket_start_s').$type<Seconds>().notNull(),
    sha256: text('sha256').notNull(),
    /**
     * Deliberately not a foreign key to `access_tokens`.
     *
     * This column exists to answer "which credential reported this", so a leaked or misbehaving
     * token can be traced through what it wrote. With `ON DELETE NO ACTION`, deleting a token that
     * ever reported would fail until its history was deleted first — destroying the very record
     * this column keeps. An audit trail has to outlive the credential it names, so orphans are the
     * point, not a defect.
     *
     * Deleting a credential does not retract what it already reported, and must not: reported state
     * records what was actually on the canvas, so it is canonical regardless of what later happens
     * to the credential that carried it. Revoking ends a holder's future access; it does not edit
     * the past, and a quorum read counting those rows is still counting real observations.
     *
     * The shape stays constrained: a 64-character lowercase hex digest is not free text, and it
     * holds for a hash whose token row is long gone. Existence is the route's job — the server
     * derives this from the authenticated credential rather than reading it off a request.
     */
    reportedWithToken: text('reported_with_token').notNull(),
    /**
     * The wplace `/me` id of the account running the reporting client, and the only key component
     * that separates reporters. A token is not a client in either direction: keyed by token, one
     * token configured on five members' userscripts would make those five a single reporter, and
     * keyed by (token, account), a member holding two tokens would count as two, forging the
     * two-distinct-client agreement the ladder prefers.
     *
     * **That makes the route the only thing between this table and forged quorum.** This is an
     * integer whose only constraint is that it is non-negative, so a route that reads it from a
     * request body lets one caller invent as many reporters as it likes for a hash of its choosing.
     *
     * The server cannot derive it the way it derives `sha256` — the value comes from wplace `/me`,
     * which answers for whoever's session asked. The route must verify the account against wplace
     * rather than trust a client's copy, and the honest ceiling is then "as many reporters as the
     * attacker holds real wplace accounts", not one.
     */
    reportedByUserId: integer('reported_by_user_id').notNull(),
  },
  (table) => [
    // One row per reporter per observation, so quorum is COUNT(*) over distinct reporters: a client
    // replaying its own hash cannot forge multi-client agreement, and competing hashes for one
    // bucket each get their own rows.
    //
    // Repetition is all it is safe from. The key component that separates reporters is
    // `reported_by_user_id`, and what keeps two rows from being one hostile client is the route
    // verifying that account — see the note on that column. Nothing in this table can check it.
    //
    // `sha256` is also in the key, so a client can still mint one row per distinct image for one
    // tile and bucket. The server verifies every hash against the bytes it stores, so each such row
    // costs a real upload. A writer that ever takes this value from a request body unchecked
    // reopens it.
    primaryKey({
      columns: [
        table.season,
        table.tileX,
        table.tileY,
        table.resolutionS,
        table.bucketStartS,
        table.sha256,
        table.reportedByUserId,
      ],
    }),
    index('tile_history_sha256_idx').on(table.sha256),
    check(
      'tile_history_resolution_s_check',
      sql`${table.resolutionS} IN ${inList(TILE_HISTORY_RESOLUTIONS)}`,
    ),
    check(
      'tile_history_season_check',
      sql`typeof(${table.season}) = 'integer' AND ${table.season} >= 0`,
    ),
    // The content digest gets the rule its credential sibling has. A BLOB stored here is invisible
    // to text lookups and cannot satisfy the wire's Chunk.hash or an R2 object key, and two
    // spellings of one hash split the quorum they should agree on.
    check('tile_history_sha256_check', sha256Hex(table.sha256)),
    check('tile_history_reported_with_token_check', sha256Hex(table.reportedWithToken)),
    check(
      'tile_history_reported_by_user_id_check',
      sql`typeof(${table.reportedByUserId}) = 'integer' AND ${table.reportedByUserId} >= 0`,
    ),
    // The same rule `telemetry_buckets` states, on the ladder this table folds. A folded bucket
    // start is the floor of an observation to its tier, so {resolution: 3600, bucketStart: 3601}
    // keys a bucket overlapping the real 3600 one and the fold counts one hour as two.
    //
    // Raw observations carry resolution 0 and are exempt: their bucket start is the observation
    // time itself. The exemption is an explicit disjunct rather than `x % 0` evaluating to NULL,
    // which would pass the CHECK by accident.
    check(
      'tile_history_bucket_start_s_check',
      sql`typeof(${table.bucketStartS}) = 'integer' AND ${table.bucketStartS} >= 0
        AND (${table.resolutionS} = 0 OR ${table.bucketStartS} % ${table.resolutionS} = 0)`,
    ),
    check('tile_history_coordinate_check', tileCoordinate(table.tileX, table.tileY)),
  ],
)

/** Latest accepted canvas observation per tile, used to classify later paint repairs. */
export const canvasTiles = sqliteTable(
  'canvas_tiles',
  {
    season: integer('season').notNull(),
    tileX: integer('tile_x').notNull(),
    tileY: integer('tile_y').notNull(),
    sha256: text('sha256').notNull(),
    observedAtMs: integer('observed_at_ms').$type<Millis>().notNull(),
    /** Distinguishes the backend mirror from client reports when resolving clock skew. */
    serverOwned: integer('server_owned', { mode: 'boolean' }).notNull().default(false),
    /** Monotonic per-tile order for projecting concurrent accepted commits into derived caches. */
    commitOrder: integer('commit_order').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.season, table.tileX, table.tileY] }),
    index('canvas_tiles_sha256_idx').on(table.sha256),
    check(
      'canvas_tiles_season_check',
      sql`typeof(${table.season}) = 'integer' AND ${table.season} >= 0`,
    ),
    check('canvas_tiles_coordinate_check', tileCoordinate(table.tileX, table.tileY)),
    check('canvas_tiles_sha256_check', sha256Hex(table.sha256)),
  ],
)

export type TileBlobObjectState = 'uploading' | 'active' | 'candidate' | 'deleting' | 'deleted'

/**
 * Durable state for each physical tile object.
 *
 * `sha256` remains the public content identity. `blob_key` is the physical R2 key relative to the
 * `tiles/` namespace and changes after a deletion. A delete can therefore finish late without
 * removing bytes restored by a later ingest.
 */
export const tileBlobObjects = sqliteTable(
  'tile_blob_objects',
  {
    blobKey: text('blob_key').primaryKey(),
    sha256: text('sha256').notNull(),
    state: text('state').$type<TileBlobObjectState>().notNull(),
    discoveredAtMs: integer('discovered_at_ms').$type<Millis>().notNull(),
    deleteStartedAtMs: integer('delete_started_at_ms').$type<Millis>(),
    deleteAttempts: integer('delete_attempts').notNull().default(0),
    reclaimedAtMs: integer('reclaimed_at_ms').$type<Millis>(),
  },
  (table) => [
    index('tile_blob_objects_hash_state_idx').on(table.sha256, table.state),
    check('tile_blob_objects_sha256_check', sha256Hex(table.sha256)),
    check(
      'tile_blob_objects_key_check',
      sql`${table.blobKey} = ${table.sha256} OR substr(${table.blobKey}, 1, length(${table.sha256}) + 1) = ${table.sha256} || '/'`,
    ),
    check(
      'tile_blob_objects_state_check',
      sql`${table.state} IN ('uploading', 'active', 'candidate', 'deleting', 'deleted')`,
    ),
    check(
      'tile_blob_objects_attempts_check',
      sql`typeof(${table.deleteAttempts}) = 'integer' AND ${table.deleteAttempts} >= 0`,
    ),
  ],
)

/** In-flight ingest claims. A deletion fence and a live reservation are mutually exclusive. */
export const tileBlobReservations = sqliteTable(
  'tile_blob_reservations',
  {
    id: text('id').primaryKey(),
    sha256: text('sha256').notNull(),
    blobKey: text('blob_key')
      .notNull()
      .references(() => tileBlobObjects.blobKey, { onDelete: 'cascade' }),
    expiresAtMs: integer('expires_at_ms').$type<Millis>().notNull(),
  },
  (table) => [
    index('tile_blob_reservations_hash_expiry_idx').on(table.sha256, table.expiresAtMs),
    // Expiry sweeps run inside every reservation and commit; without a leading expiry index the
    // sweep scans the table and, under SERIALIZABLE, conflicts with every concurrent insert.
    index('tile_blob_reservations_expiry_idx').on(table.expiresAtMs),
    check('tile_blob_reservations_sha256_check', sha256Hex(table.sha256)),
  ],
)

/** The opaque R2 cursor that makes each scheduled namespace scan continue where the last stopped. */
export const tileBlobGcState = sqliteTable(
  'tile_blob_gc_state',
  {
    id: integer('id').primaryKey(),
    cursor: text('cursor'),
    completedSweeps: integer('completed_sweeps').notNull().default(0),
  },
  (table) => [
    check('tile_blob_gc_state_single_row_check', sql`${table.id} = 1`),
    check(
      'tile_blob_gc_state_sweeps_check',
      sql`typeof(${table.completedSweeps}) = 'integer' AND ${table.completedSweeps} >= 0`,
    ),
  ],
)

/** Reconstructible counts keyed to the exact artwork version and saved canvas image. */
export const templateTileMeasurements = sqliteTable(
  'template_tile_measurements',
  {
    versionId: text('version_id')
      .notNull()
      .references(() => templateVersions.id, { onDelete: 'cascade' }),
    tileX: integer('tile_x').notNull(),
    tileY: integer('tile_y').notNull(),
    hash: text('sha256').notNull(),
    correct: integer('correct').notNull(),
    wrong: integer('wrong').notNull(),
    blank: integer('blank').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.versionId, table.tileX, table.tileY, table.hash] }),
    index('template_tile_measurements_hash_idx').on(table.hash),
    check(
      'template_tile_measurements_counts_check',
      sql`${table.correct} >= 0 AND ${table.wrong} >= 0 AND ${table.blank} >= 0`,
    ),
  ],
)

/** Latest classified progress for one current template chunk. */
export const templateTileStatuses = sqliteTable(
  'template_tile_statuses',
  {
    templateId: text('template_id')
      .notNull()
      .references(() => templates.id, { onDelete: 'cascade' }),
    versionId: text('version_id')
      .notNull()
      .references(() => templateVersions.id, { onDelete: 'cascade' }),
    tileX: integer('tile_x').notNull(),
    tileY: integer('tile_y').notNull(),
    correct: integer('correct').notNull(),
    wrong: integer('wrong').notNull(),
    blank: integer('blank').notNull(),
    coloursJson: text('colours_json').notNull(),
    observedAtMs: integer('observed_at_ms').$type<Millis>().notNull(),
    /** Distinguishes backend classification from client-reported classification. */
    serverOwned: integer('server_owned', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.templateId, table.versionId, table.tileX, table.tileY] }),
    index('template_tile_statuses_version_idx').on(table.versionId),
    check('template_tile_statuses_coordinate_check', tileCoordinate(table.tileX, table.tileY)),
    check(
      'template_tile_statuses_counter_check',
      sql`typeof(${table.correct}) = 'integer' AND typeof(${table.wrong}) = 'integer'
        AND typeof(${table.blank}) = 'integer'
        AND ${table.correct} >= 0 AND ${table.wrong} >= 0 AND ${table.blank} >= 0`,
    ),
  ],
)

/** Last backend-owned classification per current template chunk, independent of client freshness. */
export const templateAlarmTileStatuses = sqliteTable(
  'template_alarm_tile_statuses',
  {
    templateId: text('template_id')
      .notNull()
      .references(() => templates.id, { onDelete: 'cascade' }),
    versionId: text('version_id')
      .notNull()
      .references(() => templateVersions.id, { onDelete: 'cascade' }),
    tileX: integer('tile_x').notNull(),
    tileY: integer('tile_y').notNull(),
    correct: integer('correct').notNull(),
    wrong: integer('wrong').notNull(),
    blank: integer('blank').notNull(),
    coloursJson: text('colours_json').notNull(),
    observedAtMs: integer('observed_at_ms').$type<Millis>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.templateId, table.versionId, table.tileX, table.tileY] }),
    index('template_alarm_tile_statuses_version_idx').on(table.versionId),
    check(
      'template_alarm_tile_statuses_coordinate_check',
      tileCoordinate(table.tileX, table.tileY),
    ),
    check(
      'template_alarm_tile_statuses_counter_check',
      sql`typeof(${table.correct}) = 'integer' AND typeof(${table.wrong}) = 'integer'
        AND typeof(${table.blank}) = 'integer'
        AND ${table.correct} >= 0 AND ${table.wrong} >= 0 AND ${table.blank} >= 0`,
    ),
  ],
)

/** Version-local high-water state and the one active alarm episode a template may own. */
export const templateAlarmStates = sqliteTable(
  'template_alarm_states',
  {
    templateId: text('template_id')
      .primaryKey()
      .references(() => templates.id, { onDelete: 'cascade' }),
    versionId: text('version_id').notNull(),
    total: integer('total').notNull(),
    peakCorrect: integer('peak_correct').notNull(),
    alarmId: text('alarm_id'),
    kind: text('kind', { enum: ['regression', 'sustained-griefing'] }),
    pixelsLost: integer('pixels_lost'),
    firstSeenMs: integer('first_seen_ms').$type<Millis>(),
    lastSeenMs: integer('last_seen_ms').$type<Millis>(),
    probeDueAtMs: integer('probe_due_at_ms').$type<Millis>(),
    probePixelsLost: integer('probe_pixels_lost'),
    /** Rejects a delayed evaluation whose evidence predates the state already persisted. */
    evaluatedAtMs: integer('evaluated_at_ms').$type<Millis>().notNull().default(sql`0`),
    /** Last live tile commit evaluated, independent of scan timestamps and alarm CAS revisions. */
    observationRevision: integer('observation_revision').notNull().default(0),
    /** Optimistic compare-and-swap guard for overlapping cron and follow-up evaluations. */
    revision: integer('revision').notNull().default(0),
  },
  (table) => [
    index('template_alarm_states_probe_due_idx').on(table.probeDueAtMs),
    check(
      'template_alarm_states_counter_check',
      sql`typeof(${table.total}) = 'integer' AND ${table.total} >= 0
        AND typeof(${table.peakCorrect}) = 'integer'
        AND ${table.peakCorrect} BETWEEN 0 AND ${table.total}`,
    ),
    check(
      'template_alarm_states_episode_check',
      sql`(${table.alarmId} IS NULL AND ${table.kind} IS NULL AND ${table.pixelsLost} IS NULL
          AND ${table.firstSeenMs} IS NULL AND ${table.lastSeenMs} IS NULL
          AND ${table.probeDueAtMs} IS NULL AND ${table.probePixelsLost} IS NULL)
        OR (${table.alarmId} IS NOT NULL
          AND ${table.kind} IN ('regression', 'sustained-griefing')
          AND typeof(${table.pixelsLost}) = 'integer' AND ${table.pixelsLost} > 0
          AND typeof(${table.firstSeenMs}) = 'integer'
          AND typeof(${table.lastSeenMs}) = 'integer'
          AND ${table.firstSeenMs} <= ${table.lastSeenMs}
          AND ((${table.probeDueAtMs} IS NULL AND ${table.probePixelsLost} IS NULL)
            OR (typeof(${table.probeDueAtMs}) = 'integer'
              AND typeof(${table.probePixelsLost}) = 'integer'
              AND ${table.probePixelsLost} > 0)))`,
    ),
  ],
)

/**
 * The one active server archive operation. While this row exists the server refuses writes and,
 * for an import, every non-archive request. `position` is the next archive record an import
 * expects; an out-of-sequence append sets it to NULL, which aborts that whole batch.
 */
export const archiveOperation = sqliteTable(
  'archive_operation',
  {
    id: integer('id').primaryKey(),
    kind: text('kind', { enum: ['export', 'import'] }).notNull(),
    operationId: text('operation_id').notNull(),
    startedAtMs: integer('started_at_ms').$type<Millis>().notNull(),
    position: integer('position').notNull(),
    stateJson: text('state_json').notNull(),
  },
  (table) => [
    check('archive_operation_single_row_check', sql`${table.id} = 1`),
    check('archive_operation_kind_check', sql`${table.kind} IN ('export', 'import')`),
  ],
)

/**
 * One archive request at a time, across every isolate and process the database serves. A call
 * takes the row by setting `holder` while it is free or expired and bumps `fence`; write batches
 * carry that fence so a stalled caller whose lease was taken over cannot commit. `holder` NULL
 * means free; `expires_at_ms` bounds how long a crashed or stalled call can keep it.
 */
export const archiveLease = sqliteTable(
  'archive_lease',
  {
    id: integer('id').primaryKey(),
    holder: text('holder'),
    fence: integer('fence').notNull(),
    expiresAtMs: integer('expires_at_ms').$type<Millis>().notNull(),
  },
  (table) => [check('archive_lease_single_row_check', sql`${table.id} = 1`)],
)
