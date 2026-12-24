import type { PixelBounds } from './slice.js'

/** A moment of the canvas in Wplace Museum's archive. Its id is the hours since 2025-01-01 UTC. */
export interface ArchiveSnapshot {
  readonly id: number
  readonly at: number
}

/** The immutable artwork and position used to interpret archived pixels. */
export interface BackfillBasis {
  readonly templateId: string
  readonly versionId: string
  readonly name: string
  readonly season: number
  readonly bbox: PixelBounds
  readonly total: number
  readonly chunks: readonly {
    readonly tileX: number
    readonly tileY: number
    readonly hash: string
  }[]
}

/** An import's progress, counted in archive tile reads: one per snapshot and tile. */
export interface BackfillProgress {
  readonly id: string
  readonly from: number
  readonly to: number
  readonly status: 'running' | 'cancelled' | 'completed' | 'failed'
  readonly completed: number
  readonly total: number
  readonly imported: number
  readonly skipped: number
  readonly failed: number
  readonly error: string | null
}

export interface BackfillJob extends BackfillProgress {
  readonly basis: BackfillBasis
}

/** One import for every template below a folder, reading each shared archive tile once. */
export interface FolderBackfillJob extends BackfillProgress {
  readonly templateIds: readonly string[]
}

/** What the backfill form offers: snapshots before the history cutoff and the tiles each reads. */
export interface BackfillCoverage {
  readonly snapshots: readonly ArchiveSnapshot[]
  readonly end: number
  readonly tileCount: number
}

export interface BackfillPreview extends BackfillCoverage {
  readonly basis: BackfillBasis
  readonly job: BackfillJob | null
}

/** A folder's coverage spans its templates: snapshots up to the latest cutoff, tiles combined. */
export interface FolderBackfillPreview extends BackfillCoverage {
  readonly bases: readonly BackfillBasis[]
  readonly job: FolderBackfillJob | null
}

/** A complete-template observation, or an explicit gap when any required tile is absent. */
export interface ArchiveProgressSample {
  readonly at: number
  readonly snapshotId: number
  readonly correct: number | null
  readonly mismatched: number | null
  readonly total: number
  /**
   * The artwork version this sample was scored against, as one template's history can span
   * versions; a composite of them when several imported histories are combined.
   */
  readonly revision?: string
}

export interface ArchiveTileFrame {
  readonly at: number
  readonly snapshotId: number
  /** A null hash marks missing coverage, never a blank canvas. */
  readonly hash: string | null
}

/**
 * How the API marks imported history. Released clients know it by this name, from when imports read
 * Hugi-R's Wplace Daily Archives on Eralyon's site, so it stays although Wplace Museum serves them.
 */
export const ARCHIVE_HISTORY_SOURCE = 'eralyon'

export interface ArchiveHistory {
  readonly source: typeof ARCHIVE_HISTORY_SOURCE
  readonly basis: BackfillBasis | null
  /**
   * The artwork bounds of every import this history reads, oldest first. A version that moved its
   * artwork keeps the imported frames of tiles only an earlier area captured. Absent on servers
   * predating it.
   */
  readonly areas?: readonly PixelBounds[]
  readonly samples: readonly ArchiveProgressSample[]
  readonly frames: readonly ArchiveTileFrame[]
}
