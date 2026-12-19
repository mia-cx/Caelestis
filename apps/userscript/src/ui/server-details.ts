import * as m from '@caelestis/i18n/messages'
import { type ServerAsset, type ServerAssetKind, serverAssetPath } from '@caelestis/shared'
import type { ServerDetailsFields } from '@caelestis/ui/elements'
import { networkFailureText } from '../error-text.js'
import {
  deleteServerAsset,
  type ServerDetailsPatch,
  updateServerDetails,
  uploadServerAsset,
} from '../server-api.js'
import { isCurrentServerConnection, serverByUrl } from '../server-connections.js'
import { serverEndpoint } from '../server-request.js'
import type { ServerConnection } from '../settings.js'
import { openModalHost } from './modal-host.js'

const assetUrl = (
  server: ServerConnection,
  kind: ServerAssetKind,
  asset: ServerAsset | undefined,
) => (asset === undefined ? null : serverEndpoint(server, serverAssetPath(kind, asset)))

/** What the dialog shows: the server's current public presentation, as this browser last read it. */
const fieldsFor = (server: ServerConnection): ServerDetailsFields => ({
  name: server.info?.name ?? '',
  description: server.info?.description ?? '',
  discordInviteUrl: server.info?.discordInviteUrl ?? '',
  homeCopy: server.info?.homeCopy ?? '',
  logoText: server.info?.logoText ?? '',
})

/**
 * Only what changed goes on the wire, so an edit to the description cannot race a rename another
 * admin made in the meantime. An emptied field becomes null, which clears the override.
 */
const patchBetween = (
  before: ServerDetailsFields,
  after: ServerDetailsFields,
): ServerDetailsPatch => ({
  ...(after.name !== before.name ? { name: after.name } : {}),
  ...(after.description !== before.description
    ? { description: after.description === '' ? null : after.description }
    : {}),
  ...(after.discordInviteUrl !== before.discordInviteUrl
    ? { discordInviteUrl: after.discordInviteUrl === '' ? null : after.discordInviteUrl }
    : {}),
  ...(after.homeCopy !== before.homeCopy
    ? { homeCopy: after.homeCopy === '' ? null : after.homeCopy }
    : {}),
  ...(after.logoText !== before.logoText
    ? { logoText: after.logoText === '' ? null : after.logoText }
    : {}),
})

/** Open the public presentation editor for one connected server. Admin only; the tree gates it. */
export const openServerDetails = (server: ServerConnection, rerender: () => void): void => {
  const current = (): ServerConnection => serverByUrl(server.url) ?? server
  const reseed = (notice: string): void => {
    const latest = current()
    dialog.update({
      ...fieldsFor(latest),
      owner: m.tags_owner_server({ server: latest.info?.name ?? latest.url }),
      logoImageUrl: assetUrl(latest, 'logo', latest.info?.logoImage),
      previewImageUrl: assetUrl(latest, 'preview', latest.info?.previewImage),
      notice,
      error: undefined,
      revision: dialog.model.revision + 1,
    })
  }
  const failure = (error: unknown): string => networkFailureText(error, 'again')
  const run = async (
    work: () => Promise<{ ok: true } | { ok: false; message: string }>,
    done: string,
  ) => {
    if (dialog.model.busy) return
    dialog.update({ busy: true, error: undefined, notice: undefined })
    try {
      if (!isCurrentServerConnection(server)) throw new Error(m.server_details_connection_changed())
      const result = await work()
      if (!result.ok) throw new Error(result.message)
      reseed(done)
    } catch (error) {
      dialog.update({ error: failure(error) })
    } finally {
      dialog.update({ busy: false })
      rerender()
    }
  }
  const dialog = openModalHost(
    'caelestis-server-details',
    {
      owner: m.tags_owner_server({ server: server.info?.name ?? server.url }),
      ...fieldsFor(server),
      logoImageUrl: assetUrl(server, 'logo', server.info?.logoImage),
      previewImageUrl: assetUrl(server, 'preview', server.info?.previewImage),
      busy: false,
      revision: 0,
    },
    {
      onIntent: (intent) => {
        switch (intent.type) {
          case 'save': {
            // Diff against what the dialog showed, not against global state: a refresh that landed
            // while the dialog was open must not make untouched fields look edited and overwrite
            // newer values.
            const patch = patchBetween(dialog.model, intent.fields)
            if (Object.keys(patch).length === 0) {
              dialog.update({ notice: m.server_details_unchanged() })
              return
            }
            // A saved edit is done; the dialog closes. Uploads and removals stay open for the next one.
            void run(() => updateServerDetails(current(), patch), m.server_details_saved()).then(
              () => {
                if (dialog.model.error === undefined) dialog.close()
              },
            )
            return
          }
          case 'upload':
            void run(
              async () =>
                uploadServerAsset(
                  current(),
                  intent.kind,
                  new Uint8Array(await intent.file.arrayBuffer()),
                  intent.file.type,
                ),
              m.server_details_uploaded({ kind: intent.kind }),
            )
            return
          case 'clear-asset':
            void run(
              () => deleteServerAsset(current(), intent.kind),
              m.server_details_removed({ kind: intent.kind }),
            )
            return
        }
      },
    },
  )
}
