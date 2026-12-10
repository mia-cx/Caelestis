import { nodeSlug, sameTemplateSurface, type TemplateSurface } from '@caelestis/shared'
import { errorText } from '../error-text.js'
import { createLocalFolder } from '../local-folders.js'
import { createNode, listServerNodes } from '../server-api.js'
import { getState, MAX_LOCAL_FOLDERS, type ServerConnection } from '../settings.js'
import type { ArchivedTemplate } from '../templates/import.js'
import {
  addLocalTemplate,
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

/**
 * How many templates an archive placed, how many of a server import's went to Local instead for
 * want of a saved position, and why the rest did not land.
 */
export interface ArchiveAdmission {
  readonly placed: number
  readonly failures: readonly string[]
  readonly keptLocal?: number
}

/**
 * The folder for each directory path under `root`, finding or making one level at a time. A
 * directory that cannot be made fails its subdirectories with it.
 */
const folderResolver = <Id>(root: Id, child: (parent: Id, name: string) => Promise<Id>) => {
  const folders = new Map<string, Promise<Id>>()
  const resolve = (path: readonly string[]): Promise<Id> => {
    const name = path.at(-1)
    if (name === undefined) return Promise.resolve(root)
    const key = path.join('/')
    let folder = folders.get(key)
    if (folder === undefined) {
      folder = resolve(path.slice(0, -1)).then((parent) => child(parent, name))
      folders.set(key, folder)
    }
    return folder
  }
  return resolve
}

/** Templates by the directory they sat in, in the order the archive lists them. */
const byFolder = (templates: readonly ArchivedTemplate[]) => {
  const groups = new Map<string, { folder: readonly string[]; templates: ImportedTemplate[] }>()
  for (const { template, folder } of templates) {
    const key = folder.join('/')
    const group = groups.get(key) ?? { folder, templates: [] }
    group.templates.push(template)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** Reuse a sibling Local folder of the same name, as the tree compares them, or make one. */
const localChild =
  (surface: TemplateSurface) =>
  async (parentId: string | null, name: string): Promise<string | null> => {
    const existing = getState().localFolders.find(
      (folder) =>
        folder.parentId === parentId &&
        sameTemplateSurface(folder.surface, surface) &&
        folder.name.toLowerCase() === name.toLowerCase(),
    )
    if (existing !== undefined) return existing.id
    const made = createLocalFolder(parentId, name, surface)
    if (made === null) throw new Error(`Local holds up to ${MAX_LOCAL_FOLDERS} folders`)
    return made.id
  }

const admitLocal = async (
  templates: readonly ArchivedTemplate[],
  root: string | null,
  surface: TemplateSurface,
): Promise<ArchiveAdmission> => {
  const folderFor = folderResolver(root, localChild(surface))
  let placed = 0
  const failures: string[] = []
  for (const group of byFolder(templates)) {
    let folderId: string | null
    try {
      folderId = await folderFor(group.folder)
    } catch (error) {
      failures.push(`${group.folder.join('/')}: ${errorText(error)}`)
      continue
    }
    const admitted: string[] = []
    for (const template of group.templates) {
      try {
        // A PNG without a saved position is kept, hidden, where it opened at the centre of the view,
        // so it survives a reload without stacking on the others. The painter shows and moves it.
        await addLocalTemplate(template, surface, true)
        if (template.source === 'image') await setLocalVisible(template.id, false)
        admitted.push(template.id)
      } catch (error) {
        failures.push(`${template.name}: ${errorText(error)}`)
      }
    }
    placed += admitted.length
    if (folderId !== null && !(await setTemplatesFolder(admitted, folderId)))
      failures.push(`${group.folder.join('/')}: imported, but not into that folder`)
  }
  return { placed, failures }
}

const admitServer = async (
  templates: readonly ArchivedTemplate[],
  server: ServerConnection,
  root: string | null,
  surface: TemplateSurface,
  rerender: () => void,
): Promise<ArchiveAdmission> => {
  if (!server.isAdmin)
    return {
      placed: 0,
      failures: ['This server needs an admin code before it can accept templates'],
    }
  const listed = await listServerNodes(server, undefined, surface)
  if (listed.status !== 'ok') return { placed: 0, failures: [serverNodesFailure(listed)] }
  const nodes = [...listed.nodes]
  // Compared as the server stores them: it slugs `City A` and `city-a` to the same path.
  const folderFor = folderResolver(root, async (parentId, name) => {
    const existing = nodes.find(
      (node) => node.parentId === parentId && nodeSlug(node.name) === nodeSlug(name),
    )
    if (existing !== undefined) return existing.id
    const made = await createNode(server, name, parentId, undefined, surface)
    if (!made.ok) throw new Error(made.message)
    nodes.push(made.node)
    return made.node.id
  })

  // A server takes a template only at a position the painter chose, and a PNG without a saved one
  // has none yet: it goes to Local instead, in its archive folders, for the painter to place.
  const unplaced = templates.filter(({ template }) => template.source === 'image')
  const kept = await admitLocal(unplaced, null, surface)
  let placed = 0
  const failures = [...kept.failures]
  for (const group of byFolder(templates.filter(({ template }) => template.source !== 'image'))) {
    let nodeId: string | null
    try {
      nodeId = await folderFor(group.folder)
    } catch (error) {
      failures.push(`${group.folder.join('/')}: ${errorText(error)}`)
      continue
    }
    const result = await importTemplatesToServer(group.templates, server, nodeId, {
      reservation: null,
      rerender,
      surface,
      placed: true,
    })
    failures.push(...result.failures)
    if (!result.started) {
      if (result.refusal !== null) failures.push(result.refusal)
      continue
    }
    const upload = await result.upload
    placed += upload.uploaded
    failures.push(...upload.failures)
  }
  return { placed, failures, keptLocal: kept.placed }
}

/**
 * Admit an archive's templates where they were saved, each in a folder that matches the directory
 * it sat in under `destination`. Folders of the same name are reused. Each template stands or falls
 * on its own, so one failure leaves the rest in place.
 */
export const admitArchive = (
  templates: readonly ArchivedTemplate[],
  destination: ArchiveDestination,
  surface: TemplateSurface,
  rerender: () => void,
): Promise<ArchiveAdmission> =>
  destination.kind === 'local'
    ? admitLocal(templates, destination.folderId, surface)
    : admitServer(templates, destination.server, destination.nodeId, surface, rerender)
