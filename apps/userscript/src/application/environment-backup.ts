import { sameTemplateSurface, type TemplateSurface } from '@caelestis/shared'
import { errorText } from '../error-text.js'
import { manifestRows } from '../server-manifests.js'
import { getState, isScopeVisible, type ServerConnection } from '../settings.js'
import {
  BACKUP_MANIFEST,
  type BackupFolder,
  type BackupTemplate,
  backupManifest,
} from '../templates/backup.js'
import {
  isPendingImage,
  localTemplates,
  type PlacedTemplate,
  templateById,
} from '../templates/catalog.js'
import { MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES, MAX_ARCHIVE_PIXELS } from '../templates/import.js'
import { serverTemplatesSettled } from '../templates/server-sync.js'
import { MAX_IMAGE_BYTES } from '../templates/template-record.js'
import { templateAsWplace } from '../templates/wplace-export.js'
import { type ZipFile, zipArchive } from '../templates/zip.js'
import { nodeScopeKey, serverTemplateKey } from '../tree-keys.js'
import { plural } from './plural.js'
import { authoringOf } from './template-authoring.js'

/**
 * Backing up one environment: everything in Local, or everything one server holds, on the canvas
 * the tree shows. The file restores through Import template, anywhere.
 */

interface Folder {
  readonly id: string
  readonly parentId: string | null
  readonly name: string
  readonly visible: boolean
}

interface Item {
  readonly folderId: string | null
  /** The drawn template, or why there is none to back up. */
  readonly template: PlacedTemplate | string
  readonly name: string
  /** A server template's publication. */
  readonly published?: boolean
}

interface Contents {
  readonly folders: readonly Folder[]
  readonly items: readonly Item[]
}

/** A backup file, and how many templates it holds. */
export interface EnvironmentBackup {
  readonly file: Blob
  readonly templates: number
}

// Every template Local keeps across a reload: an image mid-way through its first placement is not
// kept yet, and neither is a copy staged for upload to a server.
const localContents = (surface: TemplateSurface): Contents => ({
  folders: getState().localFolders.filter((folder) => sameTemplateSurface(folder.surface, surface)),
  items: localTemplates().flatMap((template) =>
    template.origin === 'local' &&
    template.staged === undefined &&
    !isPendingImage(template) &&
    sameTemplateSurface(template.surface, surface)
      ? [{ folderId: template.folderId, template, name: template.name }]
      : [],
  ),
})

/** A server's folders and templates once the artwork it is downloading has arrived. */
const serverContents = async (
  server: ServerConnection,
  surface: TemplateSurface,
): Promise<Contents> => {
  await serverTemplatesSettled(server, surface)
  const rows = manifestRows(server, surface)
  if (rows === undefined) throw new Error('this server’s templates have not loaded yet')
  return {
    folders: rows.nodes.map((node) => ({
      id: node.id,
      parentId: node.parentId,
      name: node.name,
      visible: isScopeVisible(nodeScopeKey(server.url, node.id)),
    })),
    items: rows.templates.map((row) => {
      const drawn = templateById(serverTemplateKey(server.url, row.id, surface))
      return {
        folderId: row.nodeId,
        name: row.name,
        published: row.published,
        template:
          drawn?.origin === 'server' && drawn.version === row.version
            ? drawn
            : 'has not loaded yet',
      }
    }),
  }
}

const UNSAFE_CHARACTERS = '<>:"/\\|?*'
const FIRST_PRINTABLE = 32
const MAX_SEGMENT_LENGTH = 100

/** `name` as one file or directory name that every archiver and file system accepts. */
const safeSegment = (name: string): string => {
  const safe = [...name]
    .map((character) =>
      character.charCodeAt(0) < FIRST_PRINTABLE || UNSAFE_CHARACTERS.includes(character)
        ? '_'
        : character,
    )
    .join('')
    .trim()
    .slice(0, MAX_SEGMENT_LENGTH)
  // A leading dot hides the file, and archive import skips hidden files as clutter.
  return safe === '' ? '_' : safe.replace(/^\./, '_')
}

/** Hand out names unique within one directory, as case-insensitive file systems compare them. */
const uniqueNames = () => {
  const taken = new Set<string>()
  return (base: string, extension = ''): string => {
    for (let copy = 1; ; copy++) {
      const name = `${copy === 1 ? base : `${base} (${copy})`}${extension}`
      if (taken.has(name.toLowerCase())) continue
      taken.add(name.toLowerCase())
      return name
    }
  }
}

/**
 * Each folder's directory in the archive, parents before children. A folder whose parent is
 * missing sits at the top, as the tree shows it.
 */
const directories = (folders: readonly Folder[]): Map<string | null, string> => {
  const ids = new Set(folders.map((folder) => folder.id))
  const children = new Map<string | null, Folder[]>()
  for (const folder of folders) {
    const parent = folder.parentId !== null && ids.has(folder.parentId) ? folder.parentId : null
    children.set(parent, [...(children.get(parent) ?? []), folder])
  }
  const paths = new Map<string | null, string>([[null, '']])
  const queue: Array<string | null> = [null]
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    const name = uniqueNames()
    for (const folder of children.get(parent) ?? []) {
      if (paths.has(folder.id)) continue
      paths.set(folder.id, `${paths.get(parent)}${name(safeSegment(folder.name))}/`)
      queue.push(folder.id)
    }
  }
  return paths
}

/** Check a backup against what an import reads, so a backup never makes a file it cannot restore. */
const checkBounds = ({ folders, items }: Contents): void => {
  if (folders.length + items.length + 1 > MAX_ARCHIVE_ENTRIES)
    throw new Error(
      `a backup holds up to ${(MAX_ARCHIVE_ENTRIES - 1).toLocaleString()} folders and templates`,
    )
  const area = items.reduce(
    (total, { template }) =>
      typeof template === 'string' ? total : total + template.width * template.height,
    0,
  )
  if (area > MAX_ARCHIVE_PIXELS)
    throw new Error(
      `a backup holds up to ${MAX_ARCHIVE_PIXELS.toLocaleString()} template pixels, and this holds ${area.toLocaleString()}`,
    )
}

/** At most this many templates are named when a backup is refused; the rest are counted. */
const MAX_NAMED = 3

/** Refuse a backup for the templates it could not write, each `“name” reason`. */
const refusal = (problems: readonly string[]): Error => {
  const named = problems.slice(0, MAX_NAMED).join('; ')
  const more = problems.length - MAX_NAMED
  return new Error(
    more > 0 ? `${named}; and ${plural(more, 'other template')} cannot be backed up` : named,
  )
}

/**
 * Back up Local, or `server`, on `surface`: every folder, empty ones too, and every template as a
 * `.wplace` file with its placement, pixels, source, and settings. A server's backup waits for the
 * artwork it is still downloading. A backup holds everything or is refused, naming what it could
 * not write, so restoring one always brings the whole environment back.
 */
export const backUpEnvironment = async (
  server: ServerConnection | null,
  surface: TemplateSurface,
): Promise<EnvironmentBackup> => {
  const contents = server === null ? localContents(surface) : await serverContents(server, surface)
  checkBounds(contents)
  const paths = directories(contents.folders)
  const files: ZipFile[] = []
  const folders: BackupFolder[] = contents.folders.flatMap((folder) => {
    const path = paths.get(folder.id)
    if (path === undefined) return []
    files.push({ path })
    return [{ path, name: folder.name, visible: folder.visible }]
  })

  const names = new Map<string, (base: string, extension: string) => string>()
  const templates: BackupTemplate[] = []
  const problems: string[] = []
  for (const { folderId, template, name, published } of contents.items) {
    const refuse = (reason: string) => problems.push(`“${name}” ${reason}`)
    if (typeof template === 'string') {
      refuse(template)
      continue
    }
    try {
      const file = await templateAsWplace(template, await authoringOf(template))
      if (file === null) {
        refuse('changed while it was backed up')
        continue
      }
      if (file.size > MAX_IMAGE_BYTES) {
        refuse('is too large to restore')
        continue
      }
      const directory = paths.get(folderId) ?? ''
      const unique = names.get(directory) ?? uniqueNames()
      names.set(directory, unique)
      const path = `${directory}${unique(safeSegment(name), '.wplace')}`
      files.push({ path, data: file })
      const { visible, appearance, owns, everPlaced: placed } = template
      templates.push({
        path,
        visible,
        appearance,
        owns,
        placed,
        ...(published === undefined ? {} : { published }),
      })
    } catch (error) {
      refuse(`could not be written: ${errorText(error).replace(/\.$/, '')}`)
    }
  }
  if (problems.length > 0) throw refusal(problems)

  const manifest = JSON.stringify(backupManifest(folders, templates))
  const file = await zipArchive([
    { path: BACKUP_MANIFEST, data: new Blob([manifest], { type: 'application/json' }) },
    ...files,
  ])
  if (file.size > MAX_ARCHIVE_BYTES)
    throw new Error(
      `a backup holds up to ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB, and this would be larger`,
    )
  return { file, templates: templates.length }
}

/** The download name for a backup of `environment`, made today. */
export const backupFilename = (environment: string, at = new Date()): string => {
  const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')
  return `${safeSegment(`Caelestis ${environment} backup ${day}`)}.zip`
}
