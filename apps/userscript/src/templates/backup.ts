import { isRecord } from '@caelestis/shared'
import {
  APPEARANCE_GROUPS,
  type Appearance,
  type AppearanceGroup,
  normaliseAppearance,
} from './appearance.js'
import type { PlacedTemplate } from './catalog.js'
import { MAX_TEMPLATE_NAME_LENGTH } from './template-record.js'

/**
 * The contents list of a backup.
 *
 * A backup is a ZIP archive of `.wplace` files in directories that follow their folders, which any
 * archive import already reads. This file, at the archive's root, carries what directories cannot:
 * each folder's exact name and visibility, folders with nothing in them, and each template's own
 * settings. Readers ignore keys they do not know, so other data can join a backup under its own key
 * without a new version; a change to these keys' meaning takes one.
 */

export const BACKUP_MANIFEST = 'caelestis-backup.json'
const BACKUP_FORMAT = 'caelestis-backup'
const BACKUP_VERSION = 1
/** Room for every folder and template's settings in the largest archive an import takes. */
export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024

/** A folder, by its directory in the archive: `/`-separated and ending in `/`. */
export interface BackupFolder {
  readonly path: string
  readonly name: string
  readonly visible: boolean
}

/** What a Local template keeps beside its artwork and placement. */
export type TemplateSettings = Pick<PlacedTemplate, 'visible' | 'appearance' | 'owns'>

/** What a backup keeps about a template that its `.wplace` file does not carry. */
export interface KeptTemplate extends TemplateSettings {
  /** False for a template saved before it was ever placed, which restores still to be placed. */
  readonly placed: boolean
  /** Whether painters see it; only a server's backup says. */
  readonly published?: boolean
}

/** A template's kept state, by its `.wplace` file's path. */
export interface BackupTemplate extends KeptTemplate {
  readonly path: string
}

export interface BackupManifest {
  readonly format: typeof BACKUP_FORMAT
  readonly version: typeof BACKUP_VERSION
  /** Every folder, empty ones included, parents before their children. */
  readonly folders: readonly BackupFolder[]
  readonly templates: readonly BackupTemplate[]
}

export const backupManifest = (
  folders: readonly BackupFolder[],
  templates: readonly BackupTemplate[],
): BackupManifest => ({ format: BACKUP_FORMAT, version: BACKUP_VERSION, folders, templates })

const unreadable = (): Error => new Error('the list of what this backup holds is unreadable')

/** A path inside the archive that stays inside it. */
const isArchivePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value
    .split('/')
    .every((segment, index, segments) =>
      index === segments.length - 1 ? true : segment !== '' && segment !== '.' && segment !== '..',
    )

const isAppearanceGroup = (value: unknown): value is AppearanceGroup =>
  APPEARANCE_GROUPS.some((group) => group === value)

const parseFolder = (value: unknown): BackupFolder => {
  if (
    !isRecord(value) ||
    !isArchivePath(value.path) ||
    !value.path.endsWith('/') ||
    typeof value.name !== 'string' ||
    value.name.trim() === '' ||
    value.name.length > MAX_TEMPLATE_NAME_LENGTH ||
    typeof value.visible !== 'boolean'
  )
    throw unreadable()
  return { path: value.path, name: value.name, visible: value.visible }
}

const parseTemplate = (value: unknown): BackupTemplate => {
  if (
    !isRecord(value) ||
    !isArchivePath(value.path) ||
    typeof value.visible !== 'boolean' ||
    typeof value.placed !== 'boolean' ||
    (value.published !== undefined && typeof value.published !== 'boolean')
  )
    throw unreadable()
  const owns: unknown = value.owns
  if (!Array.isArray(owns) || !owns.every(isAppearanceGroup) || new Set(owns).size !== owns.length)
    throw unreadable()
  const appearance: Appearance | null =
    value.appearance === null ? null : normaliseAppearance(value.appearance)
  if (value.appearance !== null && appearance === null) throw unreadable()
  return {
    path: value.path,
    visible: value.visible,
    appearance,
    owns,
    placed: value.placed,
    ...(value.published === undefined ? {} : { published: value.published }),
  }
}

/**
 * Read a backup's contents list. A newer version is refused rather than half-read, and so is a
 * malformed one, since restoring it would put folders and settings in the wrong places.
 */
export const parseBackupManifest = (text: string): BackupManifest => {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw unreadable()
  }
  if (!isRecord(value) || value.format !== BACKUP_FORMAT) throw unreadable()
  if (value.version !== BACKUP_VERSION)
    throw new Error('this backup was made by a newer Caelestis. Update Caelestis to restore it')
  if (!Array.isArray(value.folders) || !Array.isArray(value.templates)) throw unreadable()
  return backupManifest(value.folders.map(parseFolder), value.templates.map(parseTemplate))
}
