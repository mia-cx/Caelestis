import {
  encodeIndexedPng,
  type TemplateSurface,
  TILE_SIZE,
  TRANSPARENT_INDEX,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { allianceSurfaceCentre, currentSurface } from '../alliance-surface.js'
import { backUpEnvironment, backupFilename } from '../application/environment-backup.js'
import { type ArchiveDestination, admitArchive } from '../application/import-archive.js'
import { importTemplatesToServer, type ServerUpload } from '../application/import-to-server.js'
import { plural } from '../application/plural.js'
import { startCaptureMode } from '../claim-editor.js'
import { errorText } from '../error-text.js'
import { viewportCentre } from '../map-view.js'
import type { ServerConnection } from '../settings.js'
import { captureSelectedArtwork } from '../templates/current-artwork.js'
import { importArchive, importFile, newTemplateId } from '../templates/import.js'
import { type MoveReservation, reserveMove } from '../templates/move.js'
import { centreOf, navigateTo } from '../templates/navigate.js'
import {
  addLocalTemplate,
  removeLocalTemplate,
  setTemplateFolder,
} from '../templates/template-edits.js'
import type { ImportedTemplate } from '../templates/template-record.js'
import { localFolderIdOf } from '../tree-keys.js'
import { showToast } from './notification-host.js'
import { openTemplateStudio } from './template-studio.js'
import type { TreeTarget } from './tree-context.js'
import { hiddenNotice } from './tree-target.js'

/** Save `file` as `filename` through the browser's own download. */
export const download = (file: Blob, filename: string): void => {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.hidden = true
  document.body.appendChild(link)
  link.click()
  link.remove()
  // Revoking in the same task can cancel the download before the browser has read the blob.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

const importCentre = (surface: TemplateSurface): { x: number; y: number } =>
  surface.kind === 'world' ? (viewportCentre() ?? { x: 0, y: 0 }) : allianceSurfaceCentre(surface)

/** Ask for one file for a tree row, unless the map hides that row. `accept` filters the picker. */
const pickFile = (target: TreeTarget, accept: string, picked: (file: File) => void): void => {
  const notice = hiddenNotice(target)
  if (notice !== null) {
    showToast(notice, 'warning')
    return
  }
  const picker = document.createElement('input')
  picker.type = 'file'
  if (accept !== '') picker.accept = accept
  picker.addEventListener('change', () => {
    const file = picker.files?.[0]
    if (file !== undefined) picked(file)
  })
  picker.style.display = 'none'
  document.body.appendChild(picker)
  picker.click()
  // File inputs fire no cancel event on every browser, so a dismissed picker is reaped by time.
  setTimeout(() => picker.remove(), 60_000)
}

export const importTemplate = async (target: TreeTarget, rerender: () => void): Promise<void> => {
  const { surface } = target
  // iOS disables custom extensions such as .wplace when an accept filter is present.
  pickFile(target, surface.kind === 'world' ? '' : 'image/png,image/*', (file) => {
    void importTemplateFile(file, target, rerender, surface, importCentre(surface))
  })
}

/** Restore a backup into a tree row: its folders and templates, beside what is already there. */
export const restoreBackup = (target: TreeTarget, rerender: () => void): void => {
  const { surface } = target
  pickFile(target, '.zip,application/zip', (file) => {
    void importArchiveFile(file, target, rerender, surface, importCentre(surface))
  })
}

/** Back up the environment at a tree root to one file, or say why it cannot be backed up. */
export const backUp = async (target: TreeTarget): Promise<void> => {
  showToast(`Backing up ${target.name}…`)
  try {
    const { file, templates } = await backUpEnvironment(target.server, target.surface)
    download(file, backupFilename(target.name))
    showToast(`Backed up ${plural(templates, 'template')} from ${target.name}.`)
  } catch (error) {
    const reason = errorText(error).replace(/\.$/, '')
    showToast(`Could not back up ${target.name}: ${reason}.`, 'error')
  }
}

/**
 * Open the template studio to make a new template in a tree row, from `image` or from whatever
 * image the author brings to it.
 */
export const createFromImage = (
  target: TreeTarget,
  rerender: () => void,
  image?: { readonly image: Blob; readonly name: string },
): void => {
  const { surface } = target
  const notice = hiddenNotice(target)
  if (notice !== null) {
    showToast(notice, 'warning')
    return
  }
  const opened = openTemplateStudio(
    {
      kind: 'create',
      destination: target.name,
      surface,
      save: (template) =>
        importTemplateData([template], target, rerender, surface, null, undefined, true),
    },
    image,
  )
  if (!opened) showToast('Finish the current placement or template, then try again.', 'warning')
}

/** Template files carry their own placement; anything else is an image for the studio. */
const isTemplateFile = (file: File): boolean =>
  /\.(wplace|json)$/i.test(file.name) || file.type === 'application/json'

const isArchive = (file: File): boolean =>
  /\.zip$/i.test(file.name) || file.type === 'application/zip'

/**
 * Import every template in a ZIP archive into a tree row, in folders that follow the archive's
 * directories, and report what placed and what did not as one result.
 */
const importArchiveFile = async (
  file: File,
  target: TreeTarget,
  rerender: () => void,
  surface: TemplateSurface,
  centre: { readonly x: number; readonly y: number },
): Promise<boolean> => {
  try {
    showToast(`Reading ${file.name}…`)
    const { templates, folders, skipped } = await importArchive(file, centre)
    const destination: ArchiveDestination =
      target.server === null
        ? { kind: 'local', folderId: localFolderIdOf(target.key) }
        : { kind: 'server', server: target.server, nodeId: target.nodeId ?? null }
    const {
      placed,
      failures,
      keptLocal = 0,
      drafts = [],
    } = templates.length === 0 && folders.length === 0
      ? { placed: 0, failures: [] }
      : await admitArchive({ templates, folders }, destination, surface, rerender)
    rerender()
    const kept =
      keptLocal === 0
        ? ''
        : ` ${keptLocal.toLocaleString()} without a saved position went to Local, to place first.`
    const imported =
      (placed === 1
        ? `Imported 1 template from ${file.name}.`
        : `Imported ${placed.toLocaleString()} templates from ${file.name}.`) +
      kept +
      (drafts.length === 0
        ? ''
        : ` Not published, so only admins see them: ${drafts.map((name) => `“${name}”`).join(', ')}.`)
    const missed = [...skipped.map(({ path, reason }) => `${path}: ${reason}`), ...failures]
    const notImported = `Not imported: ${missed.map((line) => line.replace(/\.$/, '')).join('. ')}.`
    // One toast, so the count of what landed isn't replaced by the list of what didn't.
    const landed = placed + keptLocal > 0 || folders.length > 0
    if (missed.length > 0)
      showToast(landed ? `${imported} ${notImported}` : notImported, landed ? 'warning' : 'error')
    else if (landed) showToast(imported, drafts.length === 0 ? undefined : 'warning')
    else showToast('Nothing importable in that file.', 'error')
    const located = templates.find(({ template }) => template.source !== 'image')?.template
    if (placed > 0 && located !== undefined && surface.kind === 'world')
      navigateTo(centreOf(located))
    return landed
  } catch (error) {
    const reason = errorText(error).replace(/\.$/, '')
    showToast(`Could not import “${file.name}”: ${reason}.`, 'error')
    return false
  }
}

/** Import one file into a tree row. Files that carry a placement go where they belong. */
const importTemplateFile = async (
  file: File,
  target: TreeTarget,
  rerender: () => void,
  surface: TemplateSurface,
  centre: { readonly x: number; readonly y: number },
): Promise<boolean> => {
  if (isArchive(file)) return await importArchiveFile(file, target, rerender, surface, centre)
  if (!isTemplateFile(file)) {
    createFromImage(target, rerender, { image: file, name: file.name })
    return true
  }
  try {
    showToast(`Reading ${file.name}…`)
    const imported = await importFile(file, centre)
    if (imported.length === 0) {
      showToast('Nothing importable in that file.', 'error')
      return false
    }
    return await importTemplateData(imported, target, rerender, surface, null)
  } catch (error) {
    const reason = errorText(error).replace(/\.$/, '')
    showToast(`Could not import “${file.name}”: ${reason}.`, 'error')
    return false
  }
}

/** Report what an upload did. True when every template landed on the server or in Local. */
const announceUpload = (
  server: ServerConnection,
  { uploaded, failures, unsaved }: ServerUpload,
): boolean => {
  const serverName = server.info?.name ?? server.url
  if (uploaded > 0) {
    showToast(
      uploaded === 1
        ? `Imported template into ${serverName}.`
        : `Imported ${uploaded} templates into ${serverName}.`,
    )
  }
  if (failures.length > 0) {
    showToast(`Kept in Local: ${failures.join('. ')}`, 'error')
  }
  if (unsaved.length > 0) {
    showToast(`Not saved: ${unsaved.join('. ')}`, 'error')
  }
  return unsaved.length === 0
}

/**
 * Admit decoded files or captured indices through the same destination and placement flow.
 * `placed` images were positioned in the template studio, so no placement follows.
 */
const importTemplateData = async (
  imported: readonly ImportedTemplate[],
  target: TreeTarget,
  rerender: () => void,
  surface: TemplateSurface,
  reservation: MoveReservation | null,
  signal?: AbortSignal,
  placed = false,
): Promise<boolean> => {
  const first = imported[0]
  if (first === undefined) {
    reservation?.release()
    return false
  }
  if (target.server !== null) {
    const server = target.server
    const result = await importTemplatesToServer(imported, server, target.nodeId ?? null, {
      reservation,
      rerender,
      surface,
      ...(signal === undefined ? {} : { signal }),
      placed,
    })
    if (result.failures.length > 0) showToast(result.failures.join('. '), 'error')
    if (!result.started) {
      if (result.refusal !== null) showToast(result.refusal, 'warning')
      return false
    }
    const announced = result.upload.then((upload) => announceUpload(server, upload))
    // The template studio stays open on false, so a template saved nowhere is not lost.
    if (!result.placementStarted) return await announced
    showToast(`Place “${first.name}”, then Apply to upload it.`, 'warning')
    void announced
    return true
  }
  // Straight into whichever Local folder was clicked. Importing from a folder's own button
  // and then finding the result at the top level would make the button a lie.
  const folderId = localFolderIdOf(target.key)
  // Each record stands or falls on its own. Rolling the whole file back on one failure would,
  // importing two templates with one slot left, admit the first, hit the cap on the second, and
  // then delete the first as well — a success thrown away to tidy up after an unrelated failure.
  const admitted: string[] = []
  const failed: string[] = []
  try {
    for (const template of imported) {
      signal?.throwIfAborted()
      try {
        await addLocalTemplate(template, surface, placed)
        admitted.push(template.id)
        if (folderId !== null && !(await setTemplateFolder(template.id, folderId)))
          failed.push(`${template.name} was imported, but not into that folder`)
      } catch (error) {
        failed.push(`${template.name}: ${String(error)}`)
      }
    }
    signal?.throwIfAborted()
    rerender()
    if (failed.length > 0) showToast(failed.join('. '), 'error')
    if (!admitted.includes(first.id)) return false

    if (placed) {
      showToast(`Created ${first.name} — ${first.width}x${first.height}`)
      return true
    }
    const moved = first.moved
    showToast(
      `Imported ${first.name} — ${first.width}x${first.height}` +
        (moved > 0 ? `, ${moved.toLocaleString()} pixels quantised` : ''),
    )
    if (first.source === 'image') {
      signal?.throwIfAborted()
      // The reservation spans persistence, so another placement cannot strand this image in
      // volatile state between admission and `beginMove`.
      if (reservation === null || !reservation.start(first.id, rerender)) {
        for (const template of imported) await removeLocalTemplate(template.id)
        rerender()
        showToast('Another placement started. Finish it, then import this image again.', 'warning')
        return false
      }
    } else {
      // It already knows where it belongs, so go and look at it — centred on the template and
      // zoomed to fit it, in-game. Changing the URL would reload and throw the import away.
      if (surface.kind === 'world') navigateTo(centreOf(first))
    }
    return true
  } catch (error) {
    if (signal?.aborted) {
      for (const id of admitted) await removeLocalTemplate(id)
    }
    rerender()
    throw error
  } finally {
    reservation?.release()
  }
}

/** Capture from canvas, or Snapshot from canvas, which only exports the selection to PNG. */
export type CanvasCapture = 'capture' | 'snapshot'

/**
 * Capture committed world art into a new template. The claim editor's tools select the art; the
 * capture downloads as a PNG, or imports into `target` as Import template would, with placement
 * starting over the source so it can be dragged onto the damaged copy. A snapshot only downloads.
 */
export const captureTemplate = (
  target: TreeTarget,
  rerender: () => void,
  purpose: CanvasCapture = 'capture',
): void => {
  const notice = purpose === 'capture' ? hiddenNotice(target) : null
  if (notice !== null) {
    showToast(notice, 'warning')
    return
  }
  if (currentSurface().kind !== 'world') {
    showToast('Capture works on the world canvas. Leave the alliance canvas first.', 'warning')
    return
  }
  const started = startCaptureMode({
    purpose,
    capture: async (selection, action, signal) => {
      signal.throwIfAborted()
      const reservation = action === 'template' ? reserveMove() : null
      if (action === 'template' && reservation === null)
        return 'Finish the current placement, then try again.'
      try {
        const indices = await captureSelectedArtwork(selection, signal)
        signal.throwIfAborted()
        const opaque = indices.reduce(
          (count, index) => count + Number(index !== TRANSPARENT_INDEX),
          0,
        )
        if (opaque === 0) return 'There is no painted art in this selection.'
        const { x, y, w, h } = selection.rect
        // Blue Marble's coordinates: tile, then pixel within it.
        const name = `${purpose === 'snapshot' ? 'Snapshot' : 'Capture'} ${Math.floor(x / TILE_SIZE)}-${Math.floor(y / TILE_SIZE)}-${x % TILE_SIZE}-${y % TILE_SIZE}`
        if (action === 'download') {
          const png = new Blob([Uint8Array.from(await encodeIndexedPng(w, h, indices))], {
            type: 'image/png',
          })
          signal.throwIfAborted()
          download(png, `${name}.png`)
          showToast(`Downloaded ${name}.png.`)
          return null
        }
        const template: ImportedTemplate = {
          id: newTemplateId(),
          name,
          source: 'image',
          originX: x,
          originY: y,
          width: w,
          height: h,
          indices,
          moved: 0,
          opaque,
        }
        const started = await importTemplateData(
          [template],
          target,
          rerender,
          WORLD_TEMPLATE_SURFACE,
          reservation,
          signal,
        )
        signal.throwIfAborted()
        return started ? null : 'Could not add the template. Try again.'
      } finally {
        reservation?.release()
      }
    },
  })
  if (!started) showToast('Leave claim mode, then capture.', 'warning')
}
