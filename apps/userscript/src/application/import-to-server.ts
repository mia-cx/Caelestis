import * as m from '@caelestis/i18n/messages'
import { encodeIndexedPng, type TemplateSurface, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { errorText } from '../error-text.js'
import { patchTemplate, uploadTemplate } from '../server-api.js'
import { isCurrentServerConnection } from '../server-connections.js'
import type { ServerConnection } from '../settings.js'
import { currentAuthoring, type TemplateAuthoring } from '../templates/authoring.js'
import { isCurrentTemplate, templateById } from '../templates/catalog.js'
import type { MoveReservation } from '../templates/move.js'
import { movingId } from '../templates/move.js'
import { templateAsPng } from '../templates/residency.js'
import {
  addLocalTemplate,
  removeLocalTemplate,
  unstageLocalTemplate,
} from '../templates/template-edits.js'
import type { ImportedTemplate } from '../templates/template-record.js'
import { authoringOf } from './template-authoring.js'
import { refreshEditedSurface } from './tree-server.js'

/**
 * What uploading the templates did. `failures` did not upload and were kept in Local; `unsaved`
 * did not upload and Local refused them too, so the caller still holds their only copy. `drafts`
 * names the uploads that were to be published and could not be, so painters do not see them yet.
 */
export interface ServerUpload {
  readonly uploaded: number
  readonly failures: readonly string[]
  readonly unsaved: readonly string[]
  readonly drafts: readonly string[]
}

/**
 * What an import to a server did. `failures` are templates Local refused to stage for placement. A
 * started import uploads straight away, or once `placementStarted` finishes; `refusal` says why one
 * did not start, when the user can do something about it.
 */
export type ServerImport =
  | {
      readonly started: false
      readonly failures: readonly string[]
      readonly refusal: string | null
    }
  | {
      readonly started: true
      readonly failures: readonly string[]
      readonly placementStarted: boolean
      readonly upload: Promise<ServerUpload>
    }

/** Where an import's uploads go, and which of them to publish. */
interface UploadTarget {
  readonly server: ServerConnection
  readonly nodeId: string | null
  readonly surface: TemplateSurface
  readonly publish: ReadonlySet<string>
}

/** Upload one template, publishing it when asked. Returns why it did not upload, or null. */
const send = async (
  to: UploadTarget,
  template: Pick<ImportedTemplate, 'id' | 'name' | 'originX' | 'originY'>,
  png: Blob,
  authoring: TemplateAuthoring | null,
  drafts: string[],
): Promise<string | null> => {
  if (!isCurrentServerConnection(to.server)) return 'the server connection changed'
  const result = await uploadTemplate(to.server, {
    nodeId: to.nodeId,
    name: template.name,
    originX: template.originX,
    originY: template.originY,
    png,
    surface: to.surface,
    authoring,
  })
  if (!result.ok) return result.message
  if (to.publish.has(template.id)) {
    const published = await patchTemplate(to.server, result.id, { published: true })
    if (!published.ok) drafts.push(template.name)
  }
  return null
}

const settle = async (
  to: UploadTarget,
  rerender: () => void,
  upload: ServerUpload,
): Promise<ServerUpload> => {
  if (upload.uploaded > 0) await refreshEditedSurface(to.server, to.surface, rerender)
  rerender()
  return upload
}

/** Upload templates that already carry a placement straight from the import. */
const uploadImported = async (
  to: UploadTarget,
  imported: readonly ImportedTemplate[],
  rerender: () => void,
  placed: boolean,
): Promise<ServerUpload> => {
  let uploaded = 0
  const failures: string[] = []
  const unsaved: string[] = []
  const drafts: string[] = []
  for (const template of imported) {
    let failure: string | null
    try {
      const encoded = await encodeIndexedPng(template.width, template.height, template.indices)
      const png = new Blob([Uint8Array.from(encoded)], { type: 'image/png' })
      failure = await send(to, template, png, await currentAuthoring(template), drafts)
    } catch (error) {
      failure = errorText(error)
    }
    if (failure === null) {
      uploaded++
      continue
    }
    // Only a template the server did not take joins Local, as an ordinary Local template.
    try {
      await addLocalTemplate(template, to.surface, placed)
      failures.push(m.import_named_failure({ name: template.name, reason: failure }))
    } catch (error) {
      unsaved.push(
        m.import_local_refused({ name: template.name, reason: failure, error: errorText(error) }),
      )
    }
  }
  return await settle(to, rerender, { uploaded, failures, unsaved, drafts })
}

/** Upload the Local drafts staged for placement, then drop the copies that uploaded. */
const uploadStaged = async (
  to: UploadTarget,
  templateIds: readonly string[],
  rerender: () => void,
): Promise<ServerUpload> => {
  let uploaded = 0
  const failures: string[] = []
  const drafts: string[] = []

  try {
    for (const templateId of templateIds) {
      const template = templateById(templateId)
      if (template === undefined) continue
      if (movingId() === template.id) {
        failures.push(m.import_upload_placement_open({ name: template.name }))
        continue
      }

      const png = await templateAsPng(template)
      if (png === null) {
        failures.push(m.import_upload_encode_failed({ name: template.name }))
        continue
      }
      if (!isCurrentTemplate(template) || movingId() === template.id) {
        failures.push(m.import_upload_changed({ name: template.name }))
        continue
      }

      const failure = await send(to, template, png, await authoringOf(template), drafts)
      if (failure !== null) {
        failures.push(m.import_named_failure({ name: template.name, reason: failure }))
        continue
      }

      uploaded++
      if (!(await removeLocalTemplate(template.id))) {
        failures.push(m.import_upload_copy_kept({ name: template.name }))
      }
    }
  } finally {
    // Uploaded copies are gone; whatever remains is kept in Local, where the sidebar lists it.
    for (const templateId of templateIds) await unstageLocalTemplate(templateId)
  }
  return await settle(to, rerender, { uploaded, failures, unsaved: [], drafts })
}

/**
 * Upload file imports to their chosen server. Templates that carry a placement upload straight
 * away; an image still to be placed is staged in Local only long enough to place it.
 */
export interface ServerImportOptions {
  /** The placement an image import waits for; released whatever happens. */
  readonly reservation: MoveReservation | null
  readonly rerender: () => void
  readonly surface?: TemplateSurface
  /** Cancels staging and the placement start; an upload that began runs to its end. */
  readonly signal?: AbortSignal
  /** Positioned in the template studio: upload straight away, without a placement. */
  readonly placed?: boolean
  /** The imports to publish once they upload; the rest stay drafts. */
  readonly publish?: ReadonlySet<string>
}

export const importTemplatesToServer = async (
  imported: readonly ImportedTemplate[],
  server: ServerConnection,
  nodeId: string | null,
  {
    reservation,
    rerender,
    surface = WORLD_TEMPLATE_SURFACE,
    signal,
    placed = false,
    publish = new Set(),
  }: ServerImportOptions,
): Promise<ServerImport> => {
  if (!server.isAdmin) {
    reservation?.release()
    return {
      started: false,
      failures: [],
      refusal: m.import_needs_admin(),
    }
  }

  const first = imported[0]
  if (first === undefined) {
    reservation?.release()
    return { started: false, failures: [], refusal: null }
  }
  const to: UploadTarget = { server, nodeId, surface, publish }
  if (first.source !== 'image' || placed) {
    reservation?.release()
    signal?.throwIfAborted()
    const upload = uploadImported(to, imported, rerender, placed)
    return { started: true, failures: [], placementStarted: false, upload }
  }
  if (reservation === null) {
    return {
      started: false,
      failures: [],
      refusal: 'Finish the current placement, then import this image again.',
    }
  }

  const admitted: string[] = []
  const failures: string[] = []
  try {
    for (const template of imported) {
      signal?.throwIfAborted()
      try {
        await addLocalTemplate(template, surface, false, true)
        admitted.push(template.id)
      } catch (error) {
        failures.push(m.import_named_failure({ name: template.name, reason: String(error) }))
      }
    }
    signal?.throwIfAborted()
    rerender()
    if (!admitted.includes(first.id)) {
      for (const id of admitted) await unstageLocalTemplate(id)
      return { started: false, failures, refusal: null }
    }

    let uploadAfterPlacement: (upload: Promise<ServerUpload>) => void = () => {}
    const upload = new Promise<ServerUpload>((resolve) => {
      uploadAfterPlacement = resolve
    })
    const started = reservation.start(first.id, () => {
      rerender()
      uploadAfterPlacement(uploadStaged(to, admitted, rerender))
    })
    if (!started) {
      for (const templateId of admitted) await removeLocalTemplate(templateId)
      rerender()
      return {
        started: false,
        failures,
        refusal: m.import_placement_started(),
      }
    }
    return { started: true, failures, placementStarted: true, upload }
  } catch (error) {
    if (signal?.aborted) {
      for (const id of admitted) await removeLocalTemplate(id)
      rerender()
    }
    throw error
  } finally {
    reservation.release()
  }
}
