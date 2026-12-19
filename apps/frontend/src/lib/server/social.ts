import * as m from '@caelestis/i18n/messages'
import type { Manifest, ServerInfo, Template, TemplateStatus } from '@caelestis/shared'
import { API_VERSION_PATH, progressFromStatus, serverAssetPath } from '@caelestis/shared'
import { DEFAULT_SOCIAL_IMAGE, SOCIAL_IMAGE_HEIGHT, SOCIAL_IMAGE_WIDTH } from '@caelestis/social'
import { discordComponentEmbed } from '@caelestis/social/discord'
import type { ObjectInfo } from '@caelestis/storage'
import { BASE_PATH, READ_PROXY_PATH } from '#lib/base-path.js'
import { pageTitle } from '#lib/server-info.js'
import { resolve } from '$app/paths'

interface SocialContext {
  server: ServerInfo | null
  manifest: Manifest | null
  statuses: readonly TemplateStatus[]
}

interface SocialImage {
  image: string
  imageType: string
  imageWidth: number | null
  imageHeight: number | null
  imageAlt: string
}

/**
 * The preview an operator uploaded, addressed through the frontend's read proxy so a crawler never
 * needs the backend origin. Absent when they have not uploaded one.
 */
const configuredPreview = (url: URL, server: ServerInfo | null): SocialImage | null => {
  if (server?.previewImage === undefined) return null
  return {
    image: new URL(
      `${READ_PROXY_PATH}${API_VERSION_PATH}${serverAssetPath('preview', server.previewImage)}`,
      url.origin,
    ).href,
    imageType: server.previewImage.contentType,
    // Dimensions are not known without decoding the upload. Crawlers accept their absence.
    imageWidth: null,
    imageHeight: null,
    imageAlt: server.name,
  }
}

/**
 * Build public, crawler-readable metadata without depending on browser credentials or state,
 * plus the Discord component embed derived from it.
 */
export const socialMetadata = async (
  url: URL,
  context: SocialContext,
  ensureImage?: (template: Template) => Promise<ObjectInfo | null>,
) => {
  const metadata = await pageMetadata(url, context, ensureImage)
  return {
    ...metadata,
    discordEmbed: discordComponentEmbed(
      metadata,
      m.social_open(),
      context.server?.discordInviteUrl,
    ),
  }
}

const pageMetadata = async (
  url: URL,
  context: SocialContext,
  ensureImage?: (template: Template) => Promise<ObjectInfo | null>,
) => {
  const { server, manifest, statuses } = context
  const siteName = server?.name ?? 'Caelestis'
  const metadata: SocialImage & {
    title: string
    description: string
    siteName: string
    url: string
  } = {
    title: pageTitle(server?.name),
    description: server?.description ?? m.social_default_description(),
    siteName,
    url: new URL(url.pathname, url.origin).href,
    ...(configuredPreview(url, server) ?? {
      image: new URL(`${BASE_PATH}${DEFAULT_SOCIAL_IMAGE}`, url.origin).href,
      imageType: 'image/png',
      imageWidth: 1200,
      imageHeight: 630,
      imageAlt: m.social_default_image_alt(),
    }),
  }
  // SvelteKit serves only under the base path, so the route starts after it.
  const [kind, encodedId] = url.pathname.slice(BASE_PATH.length).split('/').filter(Boolean)
  if (kind === undefined) metadata.title = pageTitle(server?.name, m.dashboard_home_heading())
  let id: string | undefined
  try {
    id = encodedId === undefined ? undefined : decodeURIComponent(encodedId)
  } catch {
    return metadata
  }
  if (kind === 'folder') {
    const folder = manifest?.nodes.find((node) => node.id === id)
    if (folder !== undefined) {
      metadata.title = pageTitle(server?.name, folder.name)
      metadata.description =
        folder.description || m.social_folder_description({ name: folder.name })
    }
  }
  if (kind !== 'artwork') return metadata
  const template = manifest?.templates.find((entry) => entry.id === id && entry.published)
  if (template === undefined) return metadata
  metadata.title = pageTitle(server?.name, template.name)
  const progress = progressFromStatus(
    template.totalPixels,
    statuses.find((entry) => entry.templateId === template.id),
  )
  metadata.description =
    progress === undefined || progress.total === 0
      ? m.social_template_description({ name: template.name, pixels: template.totalPixels })
      : m.social_template_description_painted({
          name: template.name,
          pixels: template.totalPixels,
          percent: Math.round((progress.completed / progress.total) * 100),
        })
  const image = await ensureImage?.(template)
  if (image != null) {
    const imageUrl = new URL(
      resolve('/social/template/[id].gif', { id: encodeURIComponent(template.id) }),
      url.origin,
    )
    imageUrl.searchParams.set('v', image.etag)
    return {
      ...metadata,
      image: imageUrl.href,
      imageType: 'image/gif',
      imageWidth: SOCIAL_IMAGE_WIDTH,
      imageHeight: SOCIAL_IMAGE_HEIGHT,
      imageAlt: m.social_timelapse_alt({ name: template.name }),
    }
  }
  return metadata
}
