import * as m from '@caelestis/i18n/messages'
import type { TemplateSurface } from '@caelestis/shared'
import type { ServerConnection } from '../settings.js'
import type { PlacedTemplate } from '../templates/catalog.js'
import { templateAsPng } from '../templates/residency.js'
import { templateAsWplace } from '../templates/wplace-export.js'
import { zipArchive } from '../templates/zip.js'
import {
  environmentContents,
  folderContents,
  safeSegment,
  writeContents,
} from './environment-archive.js'
import { authoringOf } from './template-authoring.js'
import { templateBusy } from './template-busy.js'

/** What a template exports as: `.wplace` re-imports at its place, `.png` is the artwork alone. */
export type ExportFormat = 'wplace' | 'png'

/** A folder's export, or `file: null` when nothing in it could be written. */
export interface FolderExport {
  readonly file: Blob | null
  readonly templates: number
  /** Why each template was left out, naming it. */
  readonly skipped: readonly string[]
}

const asFile = async (
  template: PlacedTemplate,
  name: string,
  format: ExportFormat,
): Promise<Blob | string> => {
  // A template that was never placed has no origin to export yet.
  if (!template.everPlaced || templateBusy(template.id, 'placing'))
    return m.export_never_placed({ name })
  const file =
    format === 'png'
      ? await templateAsPng(template)
      : await templateAsWplace(template, await authoringOf(template))
  return file ?? m.export_changed_named({ name })
}

/**
 * Export every template in folder `folderId` of Local or `server`, subfolders included, as one ZIP
 * whose directories follow the folders. `folderId: null` exports the whole environment. Templates
 * that cannot be written are skipped and named, so one bad template never blocks the rest.
 */
export const exportFolder = async (
  server: ServerConnection | null,
  surface: TemplateSurface,
  folderId: string | null,
  format: ExportFormat,
): Promise<FolderExport> => {
  const environment = await environmentContents(server, surface)
  const contents = folderId === null ? environment : folderContents(environment, folderId)
  const written = await writeContents(contents, `.${format}`, (template, name) =>
    asFile(template, name, format),
  )
  return {
    file: written.templates.length === 0 ? null : await zipArchive(written.files),
    templates: written.templates.length,
    skipped: written.problems,
  }
}

/** The download name for an export of folder `name`. */
export const folderExportFilename = (name: string): string => `${safeSegment(name)}.zip`
