import * as m from '@caelestis/i18n/messages'
import { nodeSlug, sameTemplateSurface, type TemplateSurface } from '@caelestis/shared'
import { errorText } from '../error-text.js'
import { createLocalFolder, setLocalFolderVisible } from '../local-folders.js'
import { createNode, listServerNodes } from '../server-api.js'
import { getState, MAX_LOCAL_FOLDERS, type ServerConnection } from '../settings.js'
import type { ArchivedTemplate, ArchiveImport } from '../templates/import.js'
import {
  addLocalTemplate,
  restoreTemplateSettings,
  setLocalVisible,
  setTemplatesFolder,
} from '../templates/template-edits.js'
import type { ImportedTemplate } from '../templates/template-record.js'
import { importTemplatesToServer } from './import-to-server.js'
import { serverNodesFailure } from './tree-server.js'

/** Where an archive's templates go: a Local folder or a server folder, null for the top level. */
export type ArchiveDestination =
  | { readonly kind: 'local'; readonly folderId: string | null }
  | {
      readonly kind: 'server'
      readonly server: ServerConnection
      readonly nodeId: string | null
    }

/** What an archive brings to its destination: its templates, and the folders a backup lists. */
export type Archive = Pick<ArchiveImport, 'templates' | 'folders'>

/**
 * How many templates an archive placed, how many of a server import's went to Local instead for
 * want of a saved position, and why the rest did not land. `drafts` names the templates a server
 * backup had published that arrived unpublished.
 */
export interface ArchiveAdmission {
  readonly placed: number
  readonly failures: readonly string[]
  readonly keptLocal?: number
  readonly drafts?: readonly string[]
}

/** A folder to find or make: its name, and whether it starts switched on. */
interface FolderSpec {
  readonly name: string
  readonly visible: boolean
}

type MakeFolder<Id> = (parent: Id, folder: FolderSpec) => Promise<Id>

/**
 * The folder for each directory path under `root`, finding or making one level at a time. A
 * directory that cannot be made fails its subdirectories with it. A backup names its folders;
 * any other archive's folders are named after their directories.
 */
const folderResolver = <Id>(root: Id, listed: Archive['folders'], child: MakeFolder<Id>) => {
  const specs = new Map(
    listed.map(({ path, name, visible }) => [path.join('/'), { name, visible }]),
  )
  const folders = new Map<string, Promise<Id>>()
  const resolve = (path: readonly string[]): Promise<Id> => {
    const directory = path.at(-1)
    if (directory === undefined) return Promise.resolve(root)
    const key = path.join('/')
    let folder = folders.get(key)
    if (folder === undefined) {
      const spec = specs.get(key) ?? { name: directory, visible: true }
      folder = resolve(path.slice(0, -1)).then((parent) => child(parent, spec))
      folders.set(key, folder)
    }
    return folder
  }
  return resolve
}

/** Templates by the directory they sat in, in the order the archive lists them. */
const byFolder = (templates: readonly ArchivedTemplate[]) => {
  const groups = new Map<string, { folder: readonly string[]; templates: ArchivedTemplate[] }>()
  for (const archived of templates) {
    const key = archived.folder.join('/')
    const group = groups.get(key) ?? { folder: archived.folder, templates: [] }
    group.templates.push(archived)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/**
 * Reuse a sibling Local folder of the same name, as the tree compares them, or make one. Each
 * folder stands for one directory, so two of a backup's folders that share a name stay two.
 */
const localChild = (surface: TemplateSurface): MakeFolder<string | null> => {
  const claimed = new Set<string>()
  return async (parentId, { name, visible }) => {
    const existing = getState().localFolders.find(
      (folder) =>
        !claimed.has(folder.id) &&
        folder.parentId === parentId &&
        sameTemplateSurface(folder.surface, surface) &&
        folder.name.toLowerCase() === name.toLowerCase(),
    )
    if (existing !== undefined) {
      claimed.add(existing.id)
      return existing.id
    }
    const folder = createLocalFolder(parentId, name, surface)
    if (folder === null) throw new Error(m.import_local_folder_limit({ max: MAX_LOCAL_FOLDERS }))
    claimed.add(folder.id)
    if (!visible && !setLocalFolderVisible(folder.id, false))
      throw new Error(m.import_folder_hide_failed())
    return folder.id
  }
}

/** Admit one template into Local, as the backup kept it, or as an archive import leaves it. */
const admitLocalTemplate = async (
  { template, settings }: ArchivedTemplate,
  surface: TemplateSurface,
): Promise<void> => {
  await addLocalTemplate(template, surface, settings?.placed ?? true)
  if (settings !== undefined) {
    if (!(await restoreTemplateSettings(template.id, settings)))
      throw new Error('restored, but without its visibility and appearance')
  } else if (template.source === 'image') {
    // A PNG without a saved position is kept, hidden, where it opened at the centre of the view,
    // so it survives a reload without stacking on the others. The painter shows and moves it.
    await setLocalVisible(template.id, false)
  }
}

const admitLocal = async (
  { templates, folders }: Archive,
  root: string | null,
  surface: TemplateSurface,
): Promise<ArchiveAdmission> => {
  const folderFor = folderResolver(root, folders, localChild(surface))
  const failures: string[] = []
  for (const { path } of folders) {
    try {
      await folderFor(path)
    } catch (error) {
      failures.push(`${path.join('/')}: ${errorText(error)}`)
    }
  }
  let placed = 0
  for (const group of byFolder(templates)) {
    let folderId: string | null
    try {
      folderId = await folderFor(group.folder)
    } catch (error) {
      failures.push(`${group.folder.join('/')}: ${errorText(error)}`)
      continue
    }
    const admitted: string[] = []
    for (const archived of group.templates) {
      try {
        await admitLocalTemplate(archived, surface)
        admitted.push(archived.template.id)
      } catch (error) {
        failures.push(
          m.import_named_failure({ name: archived.template.name, reason: errorText(error) }),
        )
      }
    }
    placed += admitted.length
    if (folderId !== null && !(await setTemplatesFolder(admitted, folderId)))
      failures.push(m.import_archive_folder_failed({ folder: group.folder.join('/') }))
  }
  return { placed, failures }
}

const admitServer = async (
  { templates, folders }: Archive,
  server: ServerConnection,
  root: string | null,
  surface: TemplateSurface,
  rerender: () => void,
): Promise<ArchiveAdmission> => {
  if (!server.isAdmin)
    return {
      placed: 0,
      failures: [m.import_needs_admin()],
    }
  const listed = await listServerNodes(server, undefined, surface)
  if (listed.status !== 'ok') return { placed: 0, failures: [serverNodesFailure(listed)] }
  const nodes = [...listed.nodes]
  const claimed = new Set<string>()
  // Compared as the server stores them: it slugs `City A` and `City-A` to the same path, which one
  // folder can hold. Each folder stands for one directory, so a second one that slugs alike is
  // made beside it as `City-A (2)` rather than merged into it.
  const folderFor = folderResolver(root, folders, async (parentId, { name }) => {
    const siblings = nodes.filter((node) => node.parentId === parentId)
    const existing = siblings.find(
      (node) => !claimed.has(node.id) && nodeSlug(node.name) === nodeSlug(name),
    )
    if (existing !== undefined) {
      claimed.add(existing.id)
      return existing.id
    }
    const taken = new Set(siblings.map((node) => nodeSlug(node.name)))
    let free = name
    for (let copy = 2; taken.has(nodeSlug(free)); copy++) free = `${name} (${copy})`
    const made = await createNode(server, free, parentId, undefined, surface)
    if (!made.ok) throw new Error(made.message)
    nodes.push(made.node)
    claimed.add(made.node.id)
    return made.node.id
  })

  // A server takes a template only at a position the painter chose. A PNG without a saved one, or a
  // backed-up template the painter never placed, has none yet: it goes to Local instead, in its
  // archive folders under their backed-up names, for the painter to place.
  const needsPlacing = ({ template, settings }: ArchivedTemplate) =>
    template.source === 'image' || settings?.placed === false
  const unplaced = templates.filter(needsPlacing)
  const unplacedFolders = folders.filter(({ path }) =>
    unplaced.some(({ folder }) => path.every((directory, index) => folder[index] === directory)),
  )
  const kept = await admitLocal({ templates: unplaced, folders: unplacedFolders }, null, surface)
  let placed = 0
  const failures = [...kept.failures]
  const drafts: string[] = []
  for (const { path } of folders) {
    try {
      await folderFor(path)
    } catch (error) {
      failures.push(`${path.join('/')}: ${errorText(error)}`)
    }
  }
  for (const group of byFolder(templates.filter((archived) => !needsPlacing(archived)))) {
    let nodeId: string | null
    try {
      nodeId = await folderFor(group.folder)
    } catch (error) {
      failures.push(`${group.folder.join('/')}: ${errorText(error)}`)
      continue
    }
    const uploads: ImportedTemplate[] = group.templates.map(({ template }) => template)
    const publish = new Set(
      group.templates.flatMap(({ template, settings }) =>
        settings?.published === true ? [template.id] : [],
      ),
    )
    const result = await importTemplatesToServer(uploads, server, nodeId, {
      reservation: null,
      rerender,
      surface,
      placed: true,
      publish,
    })
    failures.push(...result.failures)
    if (!result.started) {
      if (result.refusal !== null) failures.push(result.refusal)
      continue
    }
    const upload = await result.upload
    placed += upload.uploaded
    failures.push(...upload.failures, ...upload.unsaved)
    drafts.push(...upload.drafts)
  }
  return { placed, failures, keptLocal: kept.placed, drafts }
}

/**
 * Admit an archive's templates where they were saved, each in a folder that matches the directory
 * it sat in under `destination`, and make every folder a backup lists, empty ones too. Folders of
 * the same name already there are reused; templates always arrive as new ones, so nothing already
 * there changes. Each template stands or falls on its own, so one failure leaves the rest in place.
 *
 * A backup's template settings are this browser's, so they come back in Local only. A server
 * backup's templates come back published or not, as they were.
 */
export const admitArchive = (
  archive: Archive,
  destination: ArchiveDestination,
  surface: TemplateSurface,
  rerender: () => void,
): Promise<ArchiveAdmission> =>
  destination.kind === 'local'
    ? admitLocal(archive, destination.folderId, surface)
    : admitServer(archive, destination.server, destination.nodeId, surface, rerender)
