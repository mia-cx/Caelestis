import * as m from '@caelestis/i18n/messages'
import { sameTemplateSurface, type TemplateSurface } from '@caelestis/shared'
import { errorText } from '../error-text.js'
import { manifestRows } from '../server-manifests.js'
import { getState, isScopeVisible, type ServerConnection } from '../settings.js'
import { localTemplates, type PlacedTemplate, templateById } from '../templates/catalog.js'
import { serverTemplatesSettled } from '../templates/server-sync.js'
import type { ZipFile } from '../templates/zip.js'
import { nodeScopeKey, serverTemplateKey } from '../tree-keys.js'

/**
 * Writing an environment's folders and templates into a ZIP: what Local or a server holds, each
 * folder as a directory, each template as a file named after it. Backup and folder export share it.
 */

export interface ArchiveFolder {
  readonly id: string
  readonly parentId: string | null
  readonly name: string
  readonly visible: boolean
}

export interface ArchiveItem {
  readonly folderId: string | null
  /** The drawn template, or why there is none to write, naming it. */
  readonly template: PlacedTemplate | string
  readonly name: string
  /** A server template's publication. */
  readonly published?: boolean
}

export interface EnvironmentContents {
  readonly folders: readonly ArchiveFolder[]
  readonly items: readonly ArchiveItem[]
}

// Every template in Local but a copy staged for upload to a server. An image mid-way through its
// first placement is listed too, for each caller to keep or skip.
const localContents = (surface: TemplateSurface): EnvironmentContents => ({
  folders: getState().localFolders.filter((folder) => sameTemplateSurface(folder.surface, surface)),
  items: localTemplates().flatMap((template) =>
    template.origin === 'local' &&
    template.staged === undefined &&
    sameTemplateSurface(template.surface, surface)
      ? [{ folderId: template.folderId, template, name: template.name }]
      : [],
  ),
})

/** A server's folders and templates once the artwork it is downloading has arrived. */
const serverContents = async (
  server: ServerConnection,
  surface: TemplateSurface,
): Promise<EnvironmentContents> => {
  await serverTemplatesSettled(server, surface)
  const rows = manifestRows(server, surface)
  if (rows === undefined) throw new Error(m.archive_server_not_loaded())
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
            : m.archive_template_not_loaded({ name: row.name }),
      }
    }),
  }
}

/** Everything Local, or `server`, holds on `surface`. */
export const environmentContents = async (
  server: ServerConnection | null,
  surface: TemplateSurface,
): Promise<EnvironmentContents> =>
  server === null ? localContents(surface) : await serverContents(server, surface)

/**
 * What sits inside folder `rootId`, subfolders included, with the folder itself as the top of the
 * archive: its subfolders lose their parent, so they become top-level directories.
 */
export const folderContents = (
  { folders, items }: EnvironmentContents,
  rootId: string,
): EnvironmentContents => {
  const inside = new Set([rootId])
  for (let grew = true; grew; ) {
    grew = false
    for (const folder of folders) {
      if (folder.parentId === null || inside.has(folder.id) || !inside.has(folder.parentId))
        continue
      inside.add(folder.id)
      grew = true
    }
  }
  return {
    folders: folders.filter((folder) => folder.id !== rootId && inside.has(folder.id)),
    items: items.filter((item) => item.folderId !== null && inside.has(item.folderId)),
  }
}

const UNSAFE_CHARACTERS = '<>:"/\\|?*'
const FIRST_PRINTABLE = 32
const MAX_SEGMENT_LENGTH = 100

/** `name` as one file or directory name that every archiver and file system accepts. */
export const safeSegment = (name: string): string => {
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

type NameAllocator = ReturnType<typeof uniqueNames>

/**
 * Each folder's directory in the archive, parents before children. A folder whose parent is
 * missing sits at the top, as the tree shows it. `namesIn` hands out names within a directory, so
 * the files written there later never take a subdirectory's name.
 */
const directories = (
  folders: readonly ArchiveFolder[],
  namesIn: (directory: string) => NameAllocator,
): Map<string | null, string> => {
  const ids = new Set(folders.map((folder) => folder.id))
  const children = new Map<string | null, ArchiveFolder[]>()
  for (const folder of folders) {
    const parent = folder.parentId !== null && ids.has(folder.parentId) ? folder.parentId : null
    children.set(parent, [...(children.get(parent) ?? []), folder])
  }
  const paths = new Map<string | null, string>([[null, '']])
  const queue: Array<string | null> = [null]
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    const directory = paths.get(parent) ?? ''
    const name = namesIn(directory)
    for (const folder of children.get(parent) ?? []) {
      if (paths.has(folder.id)) continue
      paths.set(folder.id, `${directory}${name(safeSegment(folder.name))}/`)
      queue.push(folder.id)
    }
  }
  return paths
}

/** One template written into the archive, at `path`. */
export interface WrittenTemplate {
  readonly path: string
  readonly item: ArchiveItem
  readonly template: PlacedTemplate
}

export interface WrittenContents {
  /** Every directory, empty ones too, then every template file. */
  readonly files: readonly ZipFile[]
  readonly folders: ReadonlyArray<{ readonly path: string; readonly folder: ArchiveFolder }>
  readonly templates: readonly WrittenTemplate[]
  /** Why each template that was not written was left out, naming it. */
  readonly problems: readonly string[]
}

/**
 * Write `contents` as archive entries. `write` turns a template into its file, or says why it
 * cannot, naming it as `name`; each file takes the template's name and `extension`, unique within its directory.
 */
export const writeContents = async (
  { folders, items }: EnvironmentContents,
  extension: string,
  write: (template: PlacedTemplate, name: string) => Promise<Blob | string>,
): Promise<WrittenContents> => {
  const names = new Map<string, NameAllocator>()
  const namesIn = (directory: string): NameAllocator => {
    const allocator = names.get(directory) ?? uniqueNames()
    names.set(directory, allocator)
    return allocator
  }
  const paths = directories(folders, namesIn)
  const files: ZipFile[] = []
  const written: Array<{ path: string; folder: ArchiveFolder }> = []
  for (const folder of folders) {
    const path = paths.get(folder.id)
    if (path === undefined) continue
    files.push({ path })
    written.push({ path, folder })
  }

  const templates: WrittenTemplate[] = []
  const problems: string[] = []
  for (const item of items) {
    const { folderId, template, name } = item
    if (typeof template === 'string') {
      problems.push(template)
      continue
    }
    try {
      const file = await write(template, name)
      if (typeof file === 'string') {
        problems.push(file)
        continue
      }
      const directory = paths.get(folderId) ?? ''
      const path = `${directory}${namesIn(directory)(safeSegment(name), extension)}`
      files.push({ path, data: file })
      templates.push({ path, item, template })
    } catch (error) {
      problems.push(m.archive_not_written({ name, error: errorText(error).replace(/\.$/, '') }))
    }
  }
  return { files, folders: written, templates, problems }
}

/** At most this many templates are named in a message; the rest are counted. */
const MAX_NAMED = 3

/** Name the first few `problems`, then count the rest with `others`, such as "and 2 other templates…". */
export const namedProblems = (
  problems: readonly string[],
  others: (inputs: { count: number }) => string,
): string => {
  const named = problems.slice(0, MAX_NAMED).join('; ')
  const more = problems.length - MAX_NAMED
  return more > 0 ? `${named}; ${others({ count: more })}` : named
}
