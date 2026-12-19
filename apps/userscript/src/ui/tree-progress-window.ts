import * as m from '@caelestis/i18n/messages'
import { DAY_SECONDS, parseProgressWindow } from '@caelestis/shared'
import { refreshEditedSurface } from '../application/tree-server.js'
import { patchNodeProgressWindow, patchTemplate } from '../server-api.js'
import { hasServerAdminToken, isCurrentServerConnection } from '../server-connections.js'
import { manifestRows } from '../server-manifests.js'
import { openModalHost } from './modal-host.js'
import type { TreeTarget } from './tree-context.js'
import { templateStateOf } from './tree-server-template.js'

const dateInput = (at: number | null | undefined): string =>
  at == null ? '' : new Date(at * 1_000).toISOString().slice(0, 10)

const dateSeconds = (date: string, offset = 0): number | null =>
  date === '' ? null : Date.parse(`${date}T00:00:00Z`) / 1_000 + offset

/** Open the progress dates dialog for a server template or folder; admin tokens only. */
export const editProgressWindow = (target: TreeTarget, rerender: () => void): void => {
  const { server, nodeId, templateId, surface } = target
  if (server === null || (nodeId === null && templateId === undefined)) return
  if (!hasServerAdminToken(server) || !isCurrentServerConnection(server)) return
  const existing =
    templateId === undefined
      ? manifestRows(server, surface)?.nodes.find((node) => node.id === nodeId)
      : templateStateOf(target)
  if (existing == null) return
  const window = existing.progressWindow
  const dialog = openModalHost(
    'caelestis-progress-dates',
    {
      name: target.name,
      folder: templateId === undefined,
      dates: {
        start: dateInput(window?.start),
        end: dateInput(window?.end == null ? null : window.end - DAY_SECONDS),
      },
      busy: false,
      error: null,
    },
    {
      onIntent: (intent) => {
        const progressWindow = parseProgressWindow({
          start: dateSeconds(intent.dates.start),
          end: dateSeconds(intent.dates.end, DAY_SECONDS),
        })
        if (progressWindow === null) {
          dialog.update({ error: m.tree_progress_window_order() })
          return
        }
        if (!isCurrentServerConnection(server) || !hasServerAdminToken(server)) {
          dialog.update({
            error: m.tree_progress_window_connection(),
          })
          return
        }
        dialog.update({ busy: true, error: null })
        const save =
          templateId === undefined && nodeId !== null
            ? patchNodeProgressWindow(server, nodeId, progressWindow)
            : templateId === undefined
              ? null
              : patchTemplate(server, templateId, { progressWindow })
        void save?.then(async (result) => {
          if (!result.ok) {
            dialog.update({ busy: false, error: result.message })
            return
          }
          dialog.close()
          await refreshEditedSurface(server, surface, rerender)
        })
      },
    },
  )
}
