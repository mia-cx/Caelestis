import * as m from '@caelestis/i18n/messages'
import { MAX_TEMPLATE_SOURCE_BYTES, parseTemplateRecipe, sha256Hex } from '@caelestis/shared'
import { errorText } from '../error-text.js'
import { serverByUrl } from '../server-connections.js'
import { serverRequest } from '../server-request.js'
import type { ServerRead } from '../server-transport.js'
import type { ServerConnection } from '../settings.js'
import { currentAuthoring, type TemplateAuthoring } from '../templates/authoring.js'
import type { PlacedTemplate } from '../templates/catalog.js'
import { templatePixels } from '../templates/residency.js'

const serverGet = <Read extends ServerRead>(server: ServerConnection, path: string, read: Read) =>
  serverRequest(server, path, { limits: 'interactive', read })

/**
 * The source and recipe behind a server version. Null for processed-only versions. The server is
 * not trusted: the source must hash to what the recipe names.
 */
export const readServerAuthoring = async (
  server: ServerConnection,
  versionId: string,
  indices: Uint8Array,
): Promise<TemplateAuthoring | null> => {
  const recipeRead = await serverGet(server, `/recipes/${versionId}`, 'json')
  if (recipeRead.response.status === 404) return null
  if (!recipeRead.response.ok)
    throw new Error(m.server_api_status({ status: recipeRead.response.status }))
  const body = recipeRead.body
  const recipe = parseTemplateRecipe(
    typeof body === 'object' && body !== null && 'recipe' in body ? body.recipe : null,
  )
  if (recipe === null) throw new Error(m.authoring_unreadable_recipe())
  const source = await serverGet(server, `/sources/${recipe.source.sha256}`, 'bytes')
  if (!source.response.ok) throw new Error(m.server_api_status({ status: source.response.status }))
  const bytes = source.body
  if (
    bytes.byteLength > MAX_TEMPLATE_SOURCE_BYTES ||
    (await sha256Hex(bytes)) !== recipe.source.sha256
  )
    throw new Error(m.authoring_source_mismatch())
  // A version's chunks are the artwork its recipe produced, so these indices are that artwork.
  return {
    source: new Blob([bytes], { type: 'image/png' }),
    recipe,
    artwork: await sha256Hex(indices),
  }
}

/**
 * The source and recipe that still describe a template's pixels, wherever it lives: on the local
 * record, or on the server version it was loaded from.
 */
export const authoringOf = async (template: PlacedTemplate): Promise<TemplateAuthoring | null> => {
  if (template.origin === 'wplace') return null
  if (template.origin === 'local') {
    if (template.authoring === undefined) return null
    return await currentAuthoring({ ...template, indices: await templatePixels(template) })
  }
  const server = serverByUrl(template.server.url)
  if (server === undefined) return null
  return await readServerAuthoring(server, template.version, await templatePixels(template))
}

/**
 * `authoringOf` for copies and moves. A failed read stops the transfer instead of letting a move
 * delete the only copy of the source.
 */
export const transferAuthoring = async (
  template: PlacedTemplate,
): Promise<{ readonly authoring: TemplateAuthoring | null } | { readonly message: string }> => {
  try {
    return { authoring: await authoringOf(template) }
  } catch (error) {
    return {
      message: m.authoring_read_failed({ name: template.name, reason: errorText(error) }),
    }
  }
}
