import type { TemplateSurface } from '@caelestis/shared'
import type { ServerConnection } from '../settings.js'
import { BACKUP_MANIFEST, backupManifest } from '../templates/backup.js'
import { isPendingImage } from '../templates/catalog.js'
import { MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES, MAX_ARCHIVE_PIXELS } from '../templates/import.js'
import { MAX_IMAGE_BYTES } from '../templates/template-record.js'
import { templateAsWplace } from '../templates/wplace-export.js'
import { zipArchive } from '../templates/zip.js'
import {
  type EnvironmentContents,
  environmentContents,
  namedProblems,
  safeSegment,
  writeContents,
} from './environment-archive.js'
import { authoringOf } from './template-authoring.js'

/**
 * Backing up one environment: everything in Local, or everything one server holds, on the canvas
 * the tree shows. The file restores through Import template, anywhere.
 */

/** A backup file, and how many templates it holds. */
export interface EnvironmentBackup {
  readonly file: Blob
  readonly templates: number
}

/** Check a backup against what an import reads, so a backup never makes a file it cannot restore. */
const checkBounds = ({ folders, items }: EnvironmentContents): void => {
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
  const environment = await environmentContents(server, surface)
  // An image mid-way through its first placement is not kept across a reload yet.
  const contents = {
    ...environment,
    items: environment.items.filter(
      ({ template }) => typeof template === 'string' || !isPendingImage(template),
    ),
  }
  checkBounds(contents)
  const written = await writeContents(contents, '.wplace', async (template) => {
    const file = await templateAsWplace(template, await authoringOf(template))
    if (file === null) return 'changed while it was backed up'
    return file.size > MAX_IMAGE_BYTES ? 'is too large to restore' : file
  })
  if (written.problems.length > 0)
    throw new Error(namedProblems(written.problems, 'cannot be backed up'))

  const manifest = JSON.stringify(
    backupManifest(
      written.folders.map(({ path, folder }) => ({
        path,
        name: folder.name,
        visible: folder.visible,
      })),
      written.templates.map(({ path, item, template }) => {
        const { visible, appearance, owns, everPlaced: placed } = template
        return {
          path,
          visible,
          appearance,
          owns,
          placed,
          ...(item.published === undefined ? {} : { published: item.published }),
        }
      }),
    ),
  )
  const file = await zipArchive([
    { path: BACKUP_MANIFEST, data: new Blob([manifest], { type: 'application/json' }) },
    ...written.files,
  ])
  if (file.size > MAX_ARCHIVE_BYTES)
    throw new Error(
      `a backup holds up to ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB, and this would be larger`,
    )
  return { file, templates: written.templates.length }
}

/** The download name for a backup of `environment`, made today. */
export const backupFilename = (environment: string, at = new Date()): string => {
  const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')
  return `${safeSegment(`Caelestis ${environment} backup ${day}`)}.zip`
}
