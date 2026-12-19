import * as m from '@caelestis/i18n/messages'
import { namedProblems } from '../application/environment-archive.js'
import {
  type ExportFormat,
  exportFolder,
  folderExportFilename,
} from '../application/folder-export.js'
import { authoringOf } from '../application/template-authoring.js'
import { templateBusy } from '../application/template-busy.js'
import {
  type MenuEntry,
  type MenuGroups,
  showContextMenu,
} from '../application/tree-presentation.js'
import { warn } from '../debug.js'
import { errorText } from '../error-text.js'
import { serverAlarmFor } from '../server-alarms.js'
import { dismissTemplateAlarm } from '../server-api.js'
import { hasServerAdminToken } from '../server-connections.js'
import { requestServerSync } from '../server-sync-coordinator.js'
import { templateById } from '../templates/catalog.js'
import { beginMove } from '../templates/move.js'
import { templateAsPng } from '../templates/residency.js'
import { exportFilename, templateAsWplace } from '../templates/wplace-export.js'
import {
  LOCAL_ROOT_KEY,
  localFolderIdOf,
  localTemplateIdOf,
  serverScopeKey,
  serverTemplateKey,
} from '../tree-keys.js'
import { canBackfill, openBackfill } from './backfill.js'
import { showToast } from './notification-host.js'
import {
  requestTemplateAreaUpdate,
  requestTemplateArtworkUpdate,
} from './template-artwork-update.js'
import type { TreeTarget } from './tree-context.js'
import { copyToServer } from './tree-copy.js'
import { deleteTreeRow } from './tree-delete.js'
import { createFolder } from './tree-folders.js'
import {
  backUp,
  captureTemplate,
  createFromImage,
  download,
  importTemplate,
  restoreBackup,
} from './tree-import.js'
import { goToLocalTemplate, goToServerTemplate } from './tree-navigation.js'
import { editProgressWindow } from './tree-progress-window.js'
import { openServerDetails, openTagManager } from './tree-rows.js'
import {
  folderTemplatesFor,
  moveServerTemplate,
  patchServerTemplate,
  replaceFromImage,
  replaceServerArtwork,
  setServerFolderPublished,
  templateStateOf,
} from './tree-server-template.js'
import { hiddenNotice } from './tree-target.js'
import { startRenaming } from './tree-view-state.js'
import { canClaimTemplate, claimTemplate, hasOwnTemplateClaim } from './work.js'

/** `.wplace` carries placement and authoring for Wplace and Caelestis; `.png` is the artwork alone. */
const exportTemplate = async (target: TreeTarget, format: ExportFormat): Promise<void> => {
  const localId = localTemplateIdOf(target.key)
  const id =
    localId ??
    (target.server !== null && target.templateId !== undefined
      ? serverTemplateKey(target.server.url, target.templateId, target.surface)
      : null)
  const template = id === null ? undefined : templateById(id)
  if (template === undefined) {
    showToast(m.export_not_loaded(), 'warning')
    return
  }
  // A template that was never placed has no origin to export yet.
  if (!template.everPlaced || templateBusy(template.id, 'placing')) {
    showToast(m.export_finish_placing({ name: template.name }), 'warning')
    return
  }

  showToast(m.export_preparing({ name: template.name }))
  try {
    const file =
      format === 'png'
        ? await templateAsPng(template)
        : await templateAsWplace(template, await authoringOf(template))
    if (file === null) {
      showToast(m.export_changed({ name: template.name }), 'warning')
      return
    }
    download(file, exportFilename(template.name, format))
    showToast(m.export_done({ name: template.name }))
  } catch (error) {
    warn(`could not export ${template.name}`, String(error))
    showToast(m.export_failed({ name: template.name }), 'error')
  }
}

/** Download every template in a folder or category as one ZIP, naming any it had to leave out. */
const exportFolderAs = async (target: TreeTarget, format: ExportFormat): Promise<void> => {
  const folderId = target.server === null ? localFolderIdOf(target.key) : target.nodeId
  showToast(m.export_preparing({ name: target.name }))
  try {
    const { file, templates, skipped } = await exportFolder(
      target.server,
      target.surface,
      folderId,
      format,
    )
    const left = namedProblems(skipped, m.export_others_failed)
    if (file === null) {
      showToast(
        skipped.length === 0
          ? m.export_folder_empty({ name: target.name })
          : m.export_folder_failed({ name: target.name, reason: left }),
        'warning',
      )
      return
    }
    download(file, folderExportFilename(target.name))
    const exported = m.export_folder_done({ count: templates, name: target.name })
    if (skipped.length === 0) showToast(exported)
    else showToast(m.export_folder_partial({ exported, left }), 'warning')
  } catch (error) {
    showToast(
      m.export_folder_failed({ name: target.name, reason: errorText(error).replace(/\.$/, '') }),
      'error',
    )
  }
}

/**
 * The row's menu, opened by right-click, press-and-hold, or the row's menu button: every action on
 * the row plus the ones deliberately kept off it.
 *
 * Move and Delete are here rather than on the row because a row action sits under the cursor
 * during an ordinary hover: Move takes over the canvas and Delete destroys the template, and
 * neither should be one stray click away. The template's own menu on the canvas carries them too.
 *
 * Dismissed by the next pointerdown anywhere, which is what every native menu does and what people
 * try first.
 */
export const openContextMenu = (
  target: TreeTarget,
  event: MouseEvent,
  rerender: () => void,
): void => {
  const { surface } = target
  const templateId = localTemplateIdOf(target.key)
  const artworkId =
    target.server !== null && target.templateId !== undefined
      ? serverTemplateKey(target.server.url, target.templateId, surface)
      : templateId
  /** Run an edit to the template's placement or art unless the map hides it. */
  const whenDrawn = (edit: (id: string) => void) => (): void => {
    if (artworkId === null) return
    const notice = hiddenNotice(target, templateById(artworkId))
    if (notice === null) edit(artworkId)
    else showToast(notice, 'warning')
  }
  const updateArtwork = whenDrawn((id) => requestTemplateArtworkUpdate(id, rerender))
  // Area updates select with the capture editor, which only works over the world canvas.
  const updateArea: MenuEntry | null =
    surface.kind === 'world'
      ? {
          icon: 'fitScreen',
          label: m.menu_update_area(),
          returnToCanvas: true,
          run: whenDrawn((id) => requestTemplateAreaUpdate(id, rerender)),
        }
      : null
  const rename: MenuEntry = {
    icon: 'rename',
    label: m.menu_rename(),
    run: () => {
      startRenaming(target.key)
      rerender()
    },
  }
  // An environment's root manages its tag catalog, backs up everything in it, and restores into it
  // where it can take templates: Local always, a server with an admin code.
  const isRoot =
    target.key === LOCAL_ROOT_KEY ||
    (target.server !== null && target.key === serverScopeKey(target.server.url))
  const tags: MenuEntry = {
    icon: 'tag',
    label: isRoot ? m.tags_manage() : m.menu_edit_tags(),
    run: () => openTagManager(target, rerender),
  }
  const server = target.server
  const serverDetails: MenuEntry | null =
    isRoot && server !== null
      ? {
          icon: 'tune',
          label: m.server_details_title(),
          run: () => openServerDetails(server, rerender),
        }
      : null
  const remove: MenuEntry = {
    icon: 'trash',
    label: m.menu_delete(),
    danger: true,
    run: () => void deleteTreeRow(target, rerender),
  }
  const exportEntries: MenuEntry[] = [
    {
      icon: 'download',
      label: m.menu_export_wplace(),
      run: () => void exportTemplate(target, 'wplace'),
    },
    { icon: 'download', label: m.menu_export_png(), run: () => void exportTemplate(target, 'png') },
  ]
  const showOnly = target.showOnly
  const showOnlyEntry: MenuEntry | null =
    showOnly === undefined
      ? null
      : {
          icon: 'eye',
          label: m.menu_show_only(),
          run: () =>
            void showOnly().then((saved) => {
              if (!saved) showToast(m.menu_visibility_failed({ name: target.name }), 'error')
              rerender()
            }),
        }
  const lifecycle = templateStateOf(target)
  const published = lifecycle?.published ?? false
  const alarm =
    target.server === null || lifecycle === null ? null : serverAlarmFor(target.server, lifecycle)
  const dismissGrief: MenuEntry | null =
    alarm === null || target.server === null
      ? null
      : {
          icon: 'check',
          label: m.menu_dismiss_grief(),
          run: () => {
            const server = target.server
            if (server === null) return
            void dismissTemplateAlarm(server, alarm.templateId, alarm.id).then((result) => {
              if (!result.ok) showToast(result.message, 'error')
              requestServerSync('manual', 'telemetry-alarms', server)
              rerender()
            })
          },
        }
  const folderTemplates = folderTemplatesFor(target)
  const folderPublished =
    folderTemplates !== null &&
    folderTemplates.length > 0 &&
    folderTemplates.every((template) => template.published)
  const folderPublication: MenuEntry | null =
    folderTemplates === null
      ? null
      : folderPublished
        ? {
            icon: 'eyeOff',
            label: m.menu_unpublish_folder(),
            run: () => void setServerFolderPublished(target, false, rerender),
          }
        : {
            icon: 'eye',
            label: m.menu_publish_folder(),
            run: () => void setServerFolderPublished(target, true, rerender),
          }
  const folderBackfill: MenuEntry | null =
    folderTemplates !== null && canBackfill(target)
      ? { icon: 'download', label: m.menu_backfill_history(), run: () => openBackfill(target) }
      : null
  const progressDates: MenuEntry | null =
    target.server !== null &&
    hasServerAdminToken(target.server) &&
    surface.kind === 'world' &&
    (target.templateId !== undefined || target.nodeId !== null)
      ? {
          icon: 'rename',
          label: m.progress_dates_title(),
          run: () => editProgressWindow(target, rerender),
        }
      : null
  const finished = lifecycle?.finished ?? false
  const frozen = lifecycle?.timelapseFrozen === true
  const markAs: MenuEntry = {
    icon: 'taskAlt',
    label: m.menu_mark_as(),
    children: [
      {
        icon: 'flag',
        label: m.template_finished(),
        checked: finished,
        run: () => void patchServerTemplate(target, { finished: !finished }, rerender),
      },
      {
        icon: 'snowflake',
        label: m.menu_frozen(),
        checked: frozen,
        run: () => void patchServerTemplate(target, { timelapseFrozen: !frozen }, rerender),
      },
    ],
  }
  const existingGroups: MenuGroups =
    // A template on a server, which is a different set of verbs from either a folder or a local
    // template: it can be moved between folders, published, and replaced with new artwork.
    target.templateId !== undefined
      ? target.server === null || !hasServerAdminToken(target.server)
        ? { organise: exportEntries }
        : {
            organise: [
              {
                icon: 'move',
                label: m.menu_move_to_folder(),
                run: () => void moveServerTemplate(target, rerender),
              },
              ...exportEntries,
            ],
            publish: [
              published
                ? {
                    icon: 'eyeOff',
                    label: m.menu_unpublish(),
                    run: () => void patchServerTemplate(target, { published: false }, rerender),
                  }
                : {
                    icon: 'eye',
                    label: m.menu_publish(),
                    run: () => void patchServerTemplate(target, { published: true }, rerender),
                  },
              dismissGrief,
            ],
            state: [markAs, progressDates],
            artwork: [
              {
                icon: 'uploadFile',
                label: m.menu_replace_artwork(),
                run: whenDrawn(() => void replaceServerArtwork(target, rerender)),
              },
              {
                icon: 'image',
                label: m.menu_replace_from_image(),
                returnToCanvas: true,
                run: whenDrawn((id) => void replaceFromImage(target, id, rerender)),
              },
              { icon: 'reset', label: m.overlay_use_canvas_artwork(), run: updateArtwork },
              updateArea,
              canBackfill(target)
                ? {
                    icon: 'download',
                    label: m.menu_backfill_history(),
                    run: () => openBackfill(target),
                  }
                : null,
            ],
            edit: [rename, tags],
            danger: [remove],
          }
      : templateId === null
        ? {
            organise: [
              {
                icon: 'createFolder',
                label: m.menu_new_folder(),
                run: () => void createFolder(target, rerender),
              },
              {
                icon: 'uploadFile',
                label: m.menu_import_template(),
                returnToCanvas: true,
                run: () => void importTemplate(target, rerender),
              },
              {
                icon: 'image',
                label: m.menu_create_from_image(),
                returnToCanvas: true,
                run: () => createFromImage(target, rerender),
              },
              surface.kind === 'world'
                ? {
                    icon: 'capture',
                    label: m.menu_capture_from_canvas(),
                    returnToCanvas: true,
                    run: () => captureTemplate(target, rerender),
                  }
                : null,
              surface.kind === 'world'
                ? {
                    icon: 'snapshot',
                    label: m.menu_snapshot_from_canvas(),
                    returnToCanvas: true,
                    run: () => captureTemplate(target, rerender, 'snapshot'),
                  }
                : null,
            ],
            publish: [folderPublication],
            state: [progressDates],
            artwork: [folderBackfill],
            edit: [rename, tags, serverDetails],
            danger: [remove],
          }
        : {
            navigate: [
              {
                icon: 'flyTo',
                label: m.menu_fly_to(),
                returnToCanvas: true,
                run: () => goToLocalTemplate(templateId),
              },
              showOnlyEntry,
            ],
            organise: [
              {
                icon: 'move',
                label: m.menu_move(),
                returnToCanvas: true,
                run: whenDrawn((id) => {
                  // `beginMove` refuses while another placement is running, while the template is
                  // mid-delete, and when it has gone. Without this the menu entry would do nothing
                  // at all, with no placement and no explanation.
                  if (!beginMove(id, rerender)) showToast(m.menu_move_busy(), 'warning')
                }),
              },
              {
                icon: 'uploadFile',
                label: m.menu_copy_to_server(),
                run: () => void copyToServer(templateId, rerender),
              },
              ...exportEntries,
            ],
            artwork: [
              { icon: 'reset', label: m.overlay_use_canvas_artwork(), run: updateArtwork },
              updateArea,
            ],
            edit: [rename, tags],
            danger: [remove],
          }
  const claimed = hasOwnTemplateClaim(target)
  const shown =
    target.server === null || target.server.isAdmin || target.templateId !== undefined
      ? existingGroups
      : {}
  const backupEntries: ReadonlyArray<MenuEntry | null> = isRoot
    ? [
        { icon: 'download', label: m.menu_back_up(), run: () => void backUp(target) },
        target.server === null || target.server.isAdmin
          ? {
              icon: 'uploadFile',
              label: m.menu_restore_backup(),
              returnToCanvas: true,
              run: () => restoreBackup(target, rerender),
            }
          : null,
      ]
    : []
  // Every folder and category exports what it holds, whoever can see it.
  const folderExportEntries: MenuEntry[] =
    target.templateId === undefined && templateId === null
      ? [
          {
            icon: 'download',
            label: m.menu_export_wplace(),
            run: () => void exportFolderAs(target, 'wplace'),
          },
          {
            icon: 'download',
            label: m.menu_export_png(),
            run: () => void exportFolderAs(target, 'png'),
          },
        ]
      : []
  const groups: MenuGroups = {
    // Fly-to leads every template menu: on touch the menu is the only way to reach it.
    navigate: [
      lifecycle === null
        ? null
        : {
            icon: 'flyTo',
            label: m.menu_fly_to(),
            returnToCanvas: true,
            run: () => goToServerTemplate(lifecycle.bbox, surface),
          },
      showOnlyEntry,
    ],
    work:
      (target.templateId !== undefined || templateId !== null) && canClaimTemplate(target)
        ? [
            {
              icon: 'check',
              label: claimed ? m.favourites_unfavourite() : m.favourites_favourite(),
              run: () => void claimTemplate(target, rerender, claimed),
            },
          ]
        : [],
    ...shown,
    organise: [...(shown.organise ?? []), ...folderExportEntries, ...backupEntries],
  }
  showContextMenu({ rowKey: target.key, x: event.clientX, y: event.clientY }, groups, rerender)
}
