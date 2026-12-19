import * as m from '@caelestis/i18n/messages'
import { type TemplateSurface, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { errorText } from '../error-text.js'
import {
  addLocalFolders,
  leaseLocalFolder,
  nextLocalFolderId,
  removeLocalFolders,
} from '../local-folders.js'
import {
  createNode,
  deleteNode as deleteNodeOnServer,
  deleteTemplate as deleteTemplateOnServer,
  listServerNodes,
  patchTemplate,
  uploadTemplate,
} from '../server-api.js'
import type { ServerTemplate, TreeNode } from '../server-manifest.js'
import {
  getState,
  type LocalFolder,
  MAX_LOCAL_FOLDERS,
  type ServerConnection,
} from '../settings.js'
import {
  isCurrentTemplate,
  localTemplates,
  type PlacedTemplate,
  templateById,
} from '../templates/catalog.js'
import { newTemplateId } from '../templates/import.js'
import { templateAsPng } from '../templates/residency.js'
import {
  canCopyAsLocalTemplate,
  copyAsLocalTemplate,
  leaseLocalTemplate,
  removeLocalTemplate,
  setTemplateFolder,
} from '../templates/template-edits.js'
import { serverTemplateKey } from '../tree-keys.js'
import { transferAuthoring } from './template-authoring.js'
import { templateBusy } from './template-busy.js'
import {
  type DestinationAdmission,
  destinationIsAdmitted,
  refuse,
  refused,
  type TransferResult,
  type TransferSteps,
  transferThenRemove,
} from './transfer.js'
import { refreshEditedSurface } from './tree-server.js'
import { templatesForServer } from './tree-server-state.js'

/**
 * Moving a whole branch of the tree somewhere else — to another server, or into Local.
 *
 * A template on its own is a single call either way. A folder is not: it is a structure plus
 * everything hanging off it, the two sides describe that structure differently (a server has nodes
 * addressed by materialized path, Local has folders addressed by parent), and the pixels have to be
 * re-uploaded because content addressing is per server.
 */

/** Where a branch is going. */
export type Destination =
  | { readonly kind: 'server'; readonly server: ServerConnection; readonly nodeId: string | null }
  | { readonly kind: 'local'; readonly folderId: string | null }

/** Where it came from. */
export type Source =
  | { readonly kind: 'server'; readonly server: ServerConnection; readonly nodeId: string }
  | { readonly kind: 'local'; readonly folderId: string }

/** One template inside a branch, and the folder directly holding it. */
interface CarriedTemplate {
  readonly folderId: string
  readonly template: PlacedTemplate
  readonly sourceId: string
  /** The server row it was read from. Null for a Local source, whose record is its own revision. */
  readonly revision: ServerTemplate | null
}

/** One branch, flattened: each folder with the templates directly inside it. */
interface Branch {
  readonly name: string
  readonly folders: ReadonlyArray<{
    id: string
    parentId: string | null
    sourceParentId: string | null
    name: string
    description?: string
  }>
  readonly templates: readonly CarriedTemplate[]
}

/**
 * The drawn copy of a server template, which is where its pixels are.
 *
 * A server template that has not finished syncing has no pixels here, and re-downloading its chunks
 * to move it would be a second copy of something already in memory. Missing means "not yet", and
 * the move is refused rather than half-made.
 */
const drawnFor = (
  serverUrl: string,
  template: ServerTemplate,
  surface: TemplateSurface,
): PlacedTemplate | undefined => {
  const drawn = templateById(serverTemplateKey(serverUrl, template.id, surface))
  return drawn?.origin === 'server' && drawn.version === template.version ? drawn : undefined
}

const serverBranch = async (
  server: ServerConnection,
  rootId: string,
  surface: TemplateSurface,
): Promise<Branch | { readonly error: string } | null> => {
  const listed = await listServerNodes(server, undefined, surface)
  if (listed.status !== 'ok') {
    return {
      error:
        listed.status === 'unreachable'
          ? m.transplant_source_unreachable()
          : m.transplant_source_not_admitted(),
    }
  }
  const { nodes } = listed
  const root = nodes.find((node) => node.id === rootId)
  if (root === undefined) return null

  // Follow the hierarchy the manifest validated and the tree renders. Paths are compared with
  // SQLite's ASCII case fold on the wire, so a compatible server may spell a child prefix with
  // different ASCII case from its parent; a raw startsWith would silently leave that branch behind.
  const children = new Map<string, TreeNode[]>()
  for (const node of nodes) {
    if (node.parentId === null) continue
    const siblings = children.get(node.parentId) ?? []
    siblings.push(node)
    children.set(node.parentId, siblings)
  }
  const within: TreeNode[] = []
  const seen = new Set<string>()
  const stack = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined || seen.has(node.id)) continue
    seen.add(node.id)
    within.push(node)
    stack.push(...[...(children.get(node.id) ?? [])].reverse())
  }
  const folders = within.map((node: TreeNode) => ({
    id: node.id,
    parentId: node.id === rootId ? null : node.parentId,
    sourceParentId: node.parentId,
    name: node.name,
    ...(node.description === undefined ? {} : { description: node.description }),
  }))

  const templatesByNode = new Map<string, ServerTemplate[]>()
  for (const template of templatesForServer(server.url, surface)) {
    if (template.nodeId === null) continue
    const siblings = templatesByNode.get(template.nodeId) ?? []
    siblings.push(template)
    templatesByNode.set(template.nodeId, siblings)
  }
  const templates: CarriedTemplate[] = []
  for (const node of within) {
    for (const published of templatesByNode.get(node.id) ?? []) {
      const drawn = drawnFor(server.url, published, surface)
      if (drawn === undefined) return null
      templates.push({
        folderId: node.id,
        template: drawn,
        sourceId: published.id,
        revision: published,
      })
    }
  }
  return { name: root.name, folders, templates }
}

const localBranch = (rootId: string): Branch | null => {
  const all = getState().localFolders
  const root = all.find((folder) => folder.id === rootId)
  if (root === undefined) return null

  const children = new Map<string, string[]>()
  for (const folder of all) {
    if (folder.parentId === null) continue
    const siblings = children.get(folder.parentId) ?? []
    siblings.push(folder.id)
    children.set(folder.parentId, siblings)
  }
  const within = new Set<string>()
  const stack = [rootId]
  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined || within.has(id)) continue
    within.add(id)
    for (const child of children.get(id) ?? []) stack.push(child)
  }

  const folders = all
    .filter((folder) => within.has(folder.id))
    .map((folder) => ({
      id: folder.id,
      parentId: folder.id === rootId ? null : folder.parentId,
      sourceParentId: folder.parentId,
      name: folder.name,
    }))
  const templates = localTemplates().flatMap((template) =>
    template.origin === 'local' && template.folderId !== null && within.has(template.folderId)
      ? [{ folderId: template.folderId, template, sourceId: template.id, revision: null }]
      : [],
  )
  return { name: root.name, folders, templates }
}

/** Folders first, parents before children, so a destination parent always exists when needed. */
const inCreationOrder = (branch: Branch): Branch['folders'] => {
  const children = new Map<string | null, Array<Branch['folders'][number]>>()
  for (const folder of branch.folders) {
    const siblings = children.get(folder.parentId) ?? []
    siblings.push(folder)
    children.set(folder.parentId, siblings)
  }
  const out: Array<Branch['folders'][number]> = []
  const seen = new Set<string>()
  const stack = [...(children.get(null) ?? [])].reverse()
  while (stack.length > 0) {
    const folder = stack.pop()
    if (folder === undefined || seen.has(folder.id)) continue
    seen.add(folder.id)
    out.push(folder)
    const descendants = children.get(folder.id) ?? []
    for (let at = descendants.length - 1; at >= 0; at--) {
      const child = descendants[at]
      if (child !== undefined) stack.push(child)
    }
  }
  return out
}

/** What the branch's copy made at the destination. */
interface CopiedBranch extends DestinationAdmission {
  /** The root folder's identity at the destination. */
  readonly id: string
  readonly folders: number
  readonly copiedTemplates: number
}

/** Read `source` as a branch, then copy it to `destination` and take it off the source. */
const transferBranch = async (
  source: Source,
  destination: Destination,
  surface: TemplateSurface,
  rerender: () => void,
): Promise<TransferResult> => {
  const branch =
    source.kind === 'local'
      ? localBranch(source.folderId)
      : await serverBranch(source.server, source.nodeId, surface)
  if (branch !== null && 'error' in branch) return refused(branch.error)
  if (branch === null) {
    return refused(m.transplant_still_loading())
  }
  if (destination.kind === 'local') {
    const described = branch.folders.find((folder) => folder.description !== undefined)
    if (described !== undefined) {
      return refused(m.transplant_description_unsupported({ name: described.name }))
    }
    const wrapped = branch.templates.find(({ template }) => !canCopyAsLocalTemplate(template))
    if (wrapped !== undefined) {
      return refused(m.transplant_wraps({ name: wrapped.template.name }))
    }
  }

  let indexedServerTemplates: readonly ServerTemplate[] | null = null
  let serverTemplateById = new Map<string, ServerTemplate>()
  const currentServerTemplate = (server: ServerConnection, id: string) => {
    const current = templatesForServer(server.url, surface)
    if (current !== indexedServerTemplates) {
      indexedServerTemplates = current
      serverTemplateById = new Map(current.map((template) => [template.id, template]))
    }
    return serverTemplateById.get(id)
  }
  const sourceTemplateIsCurrent = (carried: CarriedTemplate): boolean => {
    if (source.kind === 'local') {
      return isCurrentTemplate(carried.template) && !templateBusy(carried.template.id, 'placing')
    }
    const current = currentServerTemplate(source.server, carried.sourceId)
    const revision = carried.revision
    return (
      current !== undefined &&
      current.nodeId === carried.folderId &&
      carried.template.origin === 'server' &&
      current.version === carried.template.version &&
      (revision === null ||
        (current.name === revision.name &&
          current.published === revision.published &&
          current.updatedAt === revision.updatedAt))
    )
  }
  const templateChanged = (carried: CarriedTemplate): string =>
    m.transplant_template_changed({ name: carried.template.name })
  const sourceFolderIds = new Set(branch.folders.map((folder) => folder.id))
  const sourceTemplateIds = new Set(branch.templates.map((carried) => carried.sourceId))
  let checkedLocalFolders: readonly LocalFolder[] | null = null
  let checkedLocalFoldersAreCurrent = false
  const sourceFoldersAreCurrent = (): boolean => {
    const folders = getState().localFolders
    if (folders === checkedLocalFolders) return checkedLocalFoldersAreCurrent
    checkedLocalFolders = folders
    const byId = new Map(folders.map((folder) => [folder.id, folder]))
    checkedLocalFoldersAreCurrent =
      branch.folders.every((folder) => {
        const current = byId.get(folder.id)
        return (
          current !== undefined &&
          current.parentId === folder.sourceParentId &&
          current.name === folder.name
        )
      }) &&
      !folders.some(
        (folder) =>
          folder.parentId !== null &&
          sourceFolderIds.has(folder.parentId) &&
          !sourceFolderIds.has(folder.id),
      )
    return checkedLocalFoldersAreCurrent
  }
  const sourceBranchIsCurrent = (): boolean => {
    if (source.kind === 'server') return branch.templates.every(sourceTemplateIsCurrent)
    return (
      sourceFoldersAreCurrent() &&
      branch.templates.every(sourceTemplateIsCurrent) &&
      !localTemplates().some(
        (template) =>
          template.origin === 'local' &&
          template.folderId !== null &&
          sourceFolderIds.has(template.folderId) &&
          !sourceTemplateIds.has(template.id),
      )
    )
  }

  const branchChanged = m.transplant_branch_changed({ name: branch.name })
  const connectionChanged = m.transplant_connection_changed()
  /** Every stop here is an error: a branch move that stops part way needs tidying by hand. */
  const stopUnless = (
    { checkpoint }: TransferSteps,
    stops: { readonly source?: string; readonly connection?: string },
  ) => checkpoint(stops, 'error')

  return await transferThenRemove<CopiedBranch>({
    connections: [source, destination].flatMap((end) =>
      end.kind === 'server' ? [end.server] : [],
    ),
    sourceIsCurrent: sourceBranchIsCurrent,
    copy: async (steps) => {
      /** Source folder id to the id it now has at the destination. */
      const mapped = new Map<string, string>()
      let folders = 0
      let copiedTemplates = 0
      const nodes: TreeNode[] = []
      const templates: DestinationAdmission['templates'][number][] = []

      // Local folders are built in memory and written once. `setState` serialises the whole state,
      // so one write per folder costs the square of the branch: a server branch of any real size
      // would lock the tab up before any of it appeared.
      const madeLocally: LocalFolder[] = []

      // A Local destination is built synchronously below. Nothing can change the server source
      // during that batch, so one check protects the whole loop without rescanning a large manifest
      // per folder.
      if (destination.kind === 'local') stopUnless(steps, { source: branchChanged })
      for (const folder of inCreationOrder(branch)) {
        const parent =
          folder.parentId === null
            ? destination.kind === 'server'
              ? destination.nodeId
              : destination.folderId
            : (mapped.get(folder.parentId) ?? null)
        if (destination.kind === 'server') {
          stopUnless(steps, { source: branchChanged, connection: connectionChanged })
          const created = await createNode(
            destination.server,
            folder.name,
            parent,
            folder.description,
            surface,
          )
          if (!created.ok) throw refuse(created.message)
          stopUnless(steps, { source: branchChanged })
          mapped.set(folder.id, created.node.id)
          nodes.push(created.node)
        } else {
          const id = nextLocalFolderId()
          madeLocally.push({ id, parentId: parent, name: folder.name, visible: true, surface })
          mapped.set(folder.id, id)
        }
        folders++
      }

      if (!addLocalFolders(madeLocally)) {
        throw refuse(m.transplant_too_many_folders({ max: MAX_LOCAL_FOLDERS }))
      }
      // `addLocalFolders` notifies the tree, which makes this new skeleton visible while templates
      // are copied one at a time. Pin every new folder synchronously before the first await, so
      // deleting a row mid-copy cannot invalidate a later assignment. No user event can run between
      // the batch and these leases.
      for (const folder of madeLocally) {
        const release = leaseLocalFolder(folder.id)
        if (release === null) {
          throw refuse(m.transplant_folder_not_kept({ name: folder.name }))
        }
        steps.hold(release)
      }

      for (const carried of branch.templates) {
        const target = mapped.get(carried.folderId)
        if (target === undefined) continue
        const { template } = carried
        if (destination.kind === 'server') {
          stopUnless(steps, { source: branchChanged, connection: connectionChanged })
          const png = await templateAsPng(template)
          if (png === null) throw refuse(m.transplant_encode_failed({ name: template.name }))
          const authoring = await transferAuthoring(template)
          if ('message' in authoring) throw refuse(authoring.message)
          if (!isCurrentTemplate(template) || templateBusy(template.id, 'placing')) {
            throw refuse(m.transplant_changed_while_copying({ name: template.name }))
          }
          if (!sourceTemplateIsCurrent(carried)) throw refuse(templateChanged(carried))
          stopUnless(steps, { connection: connectionChanged })
          const name = carried.revision?.name ?? template.name
          const uploaded = await uploadTemplate(destination.server, {
            nodeId: target,
            name,
            originX: template.originX,
            originY: template.originY,
            png,
            surface: template.surface,
            authoring: authoring.authoring,
          })
          if (!uploaded.ok) throw refuse(uploaded.message)
          const published = carried.revision?.published === true
          if (published) {
            stopUnless(steps, { source: branchChanged, connection: connectionChanged })
            const patched = await patchTemplate(destination.server, uploaded.id, {
              published: true,
            })
            if (!patched.ok) {
              throw refuse(m.transplant_publish_failed({ name: template.name }))
            }
          }
          templates.push({
            id: uploaded.id,
            nodeId: target,
            name,
            version: uploaded.version,
            published,
          })
        } else {
          stopUnless(steps, { source: branchChanged })
          const authoring = await transferAuthoring(template)
          if ('message' in authoring) throw refuse(authoring.message)
          let copied: PlacedTemplate
          try {
            copied = await copyAsLocalTemplate(template, newTemplateId(), authoring.authoring)
          } catch (error) {
            throw refuse(
              m.transplant_local_copy_failed({ name: template.name, reason: errorText(error) }),
            )
          }
          const release = leaseLocalTemplate(copied.id)
          if (release === null) {
            throw refuse(m.transplant_local_copy_not_kept({ name: template.name }))
          }
          steps.hold(release)
          if (!(await setTemplateFolder(copied.id, target))) {
            throw refuse(m.transplant_local_folder_failed({ name: template.name }))
          }
        }
        // The source can advance while the destination write itself awaits. Stop before beginning
        // the next template rather than discovering the changed earlier row only during cleanup.
        stopUnless(steps, { source: branchChanged })
        copiedTemplates++
      }

      const id = mapped.get(source.kind === 'local' ? source.folderId : source.nodeId)
      if (id === undefined) throw refuse('The moved folder has no destination identity.')
      return { id, nodes, templates, folders, copiedTemplates }
    },
    verifySource: async (copied, steps) => {
      if (destination.kind !== 'server') return
      stopUnless(steps, { connection: connectionChanged })
      await refreshEditedSurface(destination.server, surface, rerender)
      if (!(await destinationIsAdmitted(destination.server, copied, surface))) {
        throw refuse(m.transplant_destination_not_admitted())
      }
      stopUnless(steps, { source: branchChanged, connection: connectionChanged })
    },
    removeSource: async (copied, steps) => {
      if (source.kind === 'server') {
        for (const carried of branch.templates) {
          stopUnless(steps, { connection: connectionChanged })
          if (!sourceTemplateIsCurrent(carried)) throw refuse(templateChanged(carried))
          const revision = carried.revision
          if (revision === null) throw refuse(templateChanged(carried))
          const removed = await deleteTemplateOnServer(source.server, carried.sourceId, {
            version: revision.version,
            updatedAt: revision.updatedAt,
          })
          if (!removed.ok) {
            throw refuse(m.transplant_source_template_kept({ name: carried.template.name }))
          }
        }
        // Deepest first, because a server refuses to delete a node that still holds anything.
        for (const folder of [...inCreationOrder(branch)].reverse()) {
          stopUnless(steps, { connection: connectionChanged })
          const removed = await deleteNodeOnServer(source.server, folder.id)
          if (!removed.ok) {
            throw refuse(
              m.transplant_source_folder_kept({ name: folder.name, reason: removed.message }),
            )
          }
        }
      } else {
        stopUnless(steps, { connection: connectionChanged })
        const foldersChanged = m.transplant_local_folder_changed({ name: branch.name })
        if (!sourceFoldersAreCurrent()) throw refuse(foldersChanged)
        for (const carried of branch.templates) {
          if (!sourceFoldersAreCurrent()) throw refuse(foldersChanged)
          if (!sourceTemplateIsCurrent(carried)) {
            throw refuse(m.transplant_local_template_changed({ name: carried.template.name }))
          }
          if (!(await removeLocalTemplate(carried.sourceId))) {
            throw refuse(m.transplant_local_template_kept({ name: carried.template.name }))
          }
        }
        if (!sourceFoldersAreCurrent()) throw refuse(foldersChanged)
        if (
          localTemplates().some(
            (template) =>
              template.origin === 'local' &&
              template.folderId !== null &&
              sourceFolderIds.has(template.folderId),
          )
        ) {
          throw refuse(m.transplant_local_folder_new_content({ name: branch.name }))
        }
        if (!removeLocalFolders(sourceFolderIds)) {
          throw refuse(m.transplant_local_folder_kept({ name: branch.name }))
        }
      }
      return m.transplant_moved({
        name: branch.name,
        folders: copied.folders,
        templates: copied.copiedTemplates,
      })
    },
  })
}

const activeSources = new Set<string>()

/** A moving branch's identity: a JSON tuple, so it cannot be mistaken for a tree key. */
const sourceKey = (source: Source): string =>
  JSON.stringify(
    source.kind === 'local'
      ? [source.kind, source.folderId]
      : [source.kind, source.server.url, source.nodeId],
  )

/**
 * Move a whole branch: copy it to `destination`, verify, then take it off `source`.
 *
 * A Local destination folder is kept present from the source read through the final source
 * deletion.
 */
export const transplant = async (
  source: Source,
  destination: Destination,
  rerender: () => void,
  surface: TemplateSurface = WORLD_TEMPLATE_SURFACE,
): Promise<TransferResult> => {
  const key = sourceKey(source)
  if (activeSources.has(key)) return refused(m.transplant_already_moving())
  const releaseDestination =
    destination.kind === 'local' && destination.folderId !== null
      ? leaseLocalFolder(destination.folderId)
      : undefined
  if (releaseDestination === null) return refused(m.transplant_destination_gone())
  activeSources.add(key)
  try {
    const result = await transferBranch(source, destination, surface, rerender)
    const servers = new Map<string, ServerConnection>()
    if (source.kind === 'server') servers.set(source.server.url, source.server)
    if (destination.kind === 'server') servers.set(destination.server.url, destination.server)
    void Promise.all(
      [...servers.values()].map((server) => refreshEditedSurface(server, surface, rerender)),
    )
    return result
  } finally {
    releaseDestination?.()
    activeSources.delete(key)
  }
}
