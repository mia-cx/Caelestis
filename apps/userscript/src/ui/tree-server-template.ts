import * as m from '@caelestis/i18n/messages'
import { encodeIndexedPng, sameTemplateSurface, templatesInFolderSubtree } from '@caelestis/shared'
import { refreshAllianceManifest } from '../alliance-server-sync.js'
import { setFolderTemplatesPublished } from '../application/folder-publication.js'
import { serverDestinations } from '../application/server-destinations.js'
import { transferAuthoring } from '../application/template-authoring.js'
import { busyRefusal, templateBusy } from '../application/template-busy.js'
import {
  closeOperation,
  isOperationOpen,
  MAX_DESTINATIONS,
  showOperation,
  updateOperation,
} from '../application/tree-presentation.js'
import {
  refreshCurrentNodes,
  refreshEditedSurface,
  retryOptimisticMutation,
  serverNodesFailure,
} from '../application/tree-server.js'
import { serverTemplateAt } from '../application/tree-server-state.js'
import { claimBusy, runWhileBusy } from '../concurrency.js'
import { listServerNodes, patchTemplate, uploadTemplateVersion } from '../server-api.js'
import { isCurrentServerConnection, serverByUrl, serverLabel } from '../server-connections.js'
import type { ServerTemplate } from '../server-manifest.js'
import { manifestRows } from '../server-manifests.js'
import { isCurrentTemplate, localTemplates, templateById } from '../templates/catalog.js'
import { templateAsPng } from '../templates/residency.js'
import { showToast } from './notification-host.js'
import { openTemplateStudio } from './template-studio.js'
import type { TreeTarget } from './tree-context.js'

/** The template state from the same admitted snapshot that drew this row. */
export const templateStateOf = (target: TreeTarget): ServerTemplate | null =>
  target.server !== null && target.templateId !== undefined
    ? serverTemplateAt(target.server.url, target.templateId, target.surface)
    : null

/** Every template anywhere below a server folder row, or null for any other row. */
export const folderTemplatesFor = (target: TreeTarget): readonly ServerTemplate[] | null => {
  if (target.server === null || target.nodeId === null || target.templateId !== undefined)
    return null
  const rows = manifestRows(target.server, target.surface)
  return rows === undefined
    ? null
    : templatesInFolderSubtree(rows.nodes, rows.templates, target.nodeId)
}

/**
 * Move a published template into another folder on the same server.
 *
 * The context-menu alternative to dragging: useful when the destination is off-screen or a precise
 * pointer gesture is awkward.
 */
export const moveServerTemplate = async (
  target: TreeTarget,
  rerender: () => void,
): Promise<void> => {
  const { server, templateId } = target
  if (server === null || templateId === undefined) return
  const surface = target.surface
  const listed = await listServerNodes(server, undefined, surface)
  if (listed.status !== 'ok') {
    showToast(serverNodesFailure(listed), 'error')
    return
  }
  const destinations = serverDestinations(listed.nodes).filter(
    (destination) => destination.nodeId !== target.nodeId,
  )
  if (destinations.length === 0) {
    showToast(m.tree_move_nowhere(), 'warning')
    return
  }

  let id = ''
  id = showOperation(
    {
      label: m.tree_move_to({ name: target.name }),
      options: destinations.slice(0, MAX_DESTINATIONS).map((destination) => ({
        value: destination.nodeId ?? '',
        label: destination.label,
      })),
      ...(destinations.length > MAX_DESTINATIONS
        ? {
            note: m.tree_destinations_truncated({
              shown: MAX_DESTINATIONS,
              total: destinations.length,
            }),
          }
        : {}),
      confirmLabel: m.menu_move(),
    },
    rerender,
    {
      onConfirm: (value) => {
        updateOperation(id, { pending: true, cancellable: false })
        void runWhileBusy(`template:move:${templateId}`, async () => {
          const result = await patchTemplate(server, templateId, {
            nodeId: value === '' ? null : value,
          })
          closeOperation(id)
          if (!result.ok) showToast(result.message, 'error')
          void refreshEditedSurface(server, surface, rerender)
        })
      },
    },
  )
}

/**
 * Replace a published template's artwork with a local template's.
 *
 * Deliberately sourced from Local rather than from a file picker: a raw image has no placement, and
 * the origin is half of what a version *is*. Getting a template positioned locally and then pushing
 * it up is the same path Copy to a server already establishes — this is that path for artwork that
 * already exists on the server.
 */
export const replaceServerArtwork = async (
  target: TreeTarget,
  rerender: () => void,
): Promise<void> => {
  const { server, templateId } = target
  if (server === null || templateId === undefined) return
  // A new version may be any size, but it has to stay on the same surface.
  const surface = target.surface
  // Synced server and Wplace copies live in the catalog too, but only Local artwork is offered.
  const sources = localTemplates().filter(
    (candidate) => candidate.origin === 'local' && sameTemplateSurface(candidate.surface, surface),
  )
  if (sources.length === 0) {
    showToast(m.tree_replace_needs_local(), 'warning')
    return
  }

  let cancelled = false
  let id = ''
  id = showOperation(
    {
      label: m.tree_replace_with({ name: target.name }),
      options: sources.map((candidate) => ({ value: candidate.id, label: candidate.name })),
      note: m.tree_replace_note(),
      confirmLabel: m.tree_replace(),
    },
    rerender,
    {
      onCancel: () => {
        cancelled = true
      },
      onConfirm: (value) => {
        // Read fresh rather than using the list captured when the dialog opened: it has been on screen
        // while the map was in use, and the template may have been moved, renamed or redrawn since.
        const source = templateById(value)
        if (source === undefined) {
          showToast(m.tree_template_gone(), 'error')
          closeOperation(id)
          return
        }
        const busy = busyRefusal(source, 'replace')
        if (busy !== null) {
          showToast(busy, 'warning')
          return
        }
        updateOperation(id, { label: m.tree_encoding(), pending: true })
        void runWhileBusy(`template:replace:${templateId}`, async () => {
          const png = await templateAsPng(source)
          if (png === null) {
            showToast(m.tree_encode_failed(), 'error')
            closeOperation(id)
            return
          }
          const carried = await transferAuthoring(source)
          if ('message' in carried) {
            showToast(carried.message, 'error')
            closeOperation(id)
            return
          }
          if (!isCurrentTemplate(source) || templateBusy(source.id, 'placing')) {
            showToast(m.tree_changed_while_encoding({ name: source.name }), 'warning')
            return
          }
          if (cancelled || !isOperationOpen(id)) return
          if (!isCurrentServerConnection(server)) {
            showToast(m.server_disconnected_or_replaced(), 'warning')
            closeOperation(id)
            return
          }
          updateOperation(id, {
            label: m.tree_uploading({ kilobytes: Math.round(png.size / 1024) }),
            cancellable: false,
          })
          const result = await uploadTemplateVersion(server, templateId, {
            originX: source.originX,
            originY: source.originY,
            name: source.name,
            png,
            authoring: carried.authoring,
          })
          closeOperation(id)
          if (result.ok) showToast(m.tree_replaced_artwork({ name: target.name }))
          else showToast(result.message, 'error')
          const reconciliation = refreshEditedSurface(server, surface, rerender)
          if (!result.ok && result.ambiguous === true) await reconciliation
          else void reconciliation
        })
      },
    },
  )
}

/**
 * Make a server template's next version in the template studio. It starts at the template's place
 * and size, from its current source image when the server has one.
 */
export const replaceFromImage = async (
  target: TreeTarget,
  installedId: string,
  rerender: () => void,
): Promise<void> => {
  const { server, templateId } = target
  if (server === null || templateId === undefined) return
  const surface = target.surface
  const current = serverTemplateAt(server.url, templateId, surface)
  const installed = templateById(installedId)
  if (current === null || installed === undefined) {
    showToast(m.tree_template_loading(), 'warning')
    return
  }
  const carried = await transferAuthoring(installed)
  const authoring = 'authoring' in carried ? carried.authoring : null
  const opened = openTemplateStudio(
    {
      kind: 'replace',
      name: target.name,
      server: serverLabel(server),
      surface,
      width: installed.width,
      height: installed.height,
      origin: { x: installed.originX, y: installed.originY },
      save: async (template) => {
        if (!isCurrentServerConnection(server)) {
          showToast(m.server_disconnected_or_replaced(), 'warning')
          return false
        }
        const png = new Blob(
          [
            Uint8Array.from(
              await encodeIndexedPng(template.width, template.height, template.indices),
            ),
          ],
          { type: 'image/png' },
        )
        const result = await uploadTemplateVersion(server, templateId, {
          originX: template.originX,
          originY: template.originY,
          name: target.name,
          png,
          authoring: template.authoring ?? null,
        })
        const reconciliation = refreshEditedSurface(server, surface, rerender)
        if (!result.ok && result.ambiguous === true) await reconciliation
        else void reconciliation
        if (!result.ok) {
          showToast(result.message, 'error')
          return false
        }
        showToast(m.tree_replaced_artwork({ name: target.name }))
        return true
      },
    },
    authoring === null
      ? undefined
      : {
          image: authoring.source,
          name: target.name,
          saved: authoring.recipe.processor === 'ditherette' ? { crop: authoring.recipe.crop } : {},
        },
  )
  if (!opened) showToast(m.import_finish_current(), 'warning')
}

/**
 * Change a published template's state: published, which is the difference between everyone seeing
 * it and only admins, or its finished and frozen lifecycle flags.
 */
export const patchServerTemplate = async (
  target: TreeTarget,
  patch: {
    readonly published?: boolean
    readonly finished?: boolean
    readonly timelapseFrozen?: boolean
  },
  rerender: () => void,
): Promise<void> => {
  const { server, templateId } = target
  if (server === null || templateId === undefined) return
  const result = await patchTemplate(server, templateId, patch)
  if (!result.ok) showToast(result.message, 'error')
  await refreshEditedSurface(server, target.surface, rerender)
}

/** Publish or unpublish every template hanging anywhere below one server folder. */
export const setServerFolderPublished = async (
  target: TreeTarget,
  published: boolean,
  rerender: () => void,
): Promise<void> => {
  const { server, nodeId } = target
  if (server === null || nodeId === null || target.templateId !== undefined) return
  const surface = target.surface
  // One recursive batch per server, so ancestor and descendant operations cannot overlap.
  const releasePublication = claimBusy(`folder-publication:${server.url}`)
  if (releasePublication === null) {
    showToast(m.tree_publication_busy(), 'warning')
    return
  }
  try {
    if (surface.kind === 'world') {
      const refreshed = await refreshCurrentNodes(server, rerender, true)
      if (refreshed?.status !== 'admitted') {
        showToast(refreshed?.message ?? m.tree_publication_disconnected(), 'error')
        return
      }
    } else {
      await refreshAllianceManifest(server, surface)
      rerender()
    }
    const current = serverByUrl(server.url)
    if (current === undefined) {
      showToast(m.tree_publication_disconnected(), 'error')
      return
    }
    const rows = manifestRows(current, surface)
    const templates =
      rows === undefined ? null : templatesInFolderSubtree(rows.nodes, rows.templates, nodeId)
    if (templates === null) {
      showToast(m.tree_folder_unreadable({ name: target.name }), 'error')
      return
    }
    const wanted = templates.filter((template) => template.published !== published).length
    if (wanted === 0) {
      showToast(
        templates.length === 0
          ? m.tree_folder_empty({ name: target.name })
          : m.tree_folder_already({ name: target.name, published: String(published) }),
      )
      return
    }

    showToast(m.tree_publishing({ count: wanted, published: String(published) }))
    const result = await setFolderTemplatesPublished(templates, published, (template) =>
      retryOptimisticMutation(async () => {
        if (!isCurrentServerConnection(current))
          return {
            ok: false,
            message: m.server_disconnected_or_replaced(),
            stop: true,
          }
        return await patchTemplate(current, template.id, { published })
      }),
    )
    if (isCurrentServerConnection(current)) await refreshEditedSurface(current, surface, rerender)
    else rerender()
    if (result.failures.length === 0) {
      showToast(
        m.tree_published({
          count: result.succeeded,
          name: target.name,
          published: String(published),
        }),
      )
      return
    }
    showToast(
      m.tree_publication_partial({
        succeeded: result.succeeded,
        requested: result.requested,
        failed: result.failures.length,
        published: String(published),
      }),
      'error',
    )
  } finally {
    releasePublication()
  }
}
