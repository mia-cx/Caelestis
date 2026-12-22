/**
 * The part of a capture's `manifest` that shows the messages in `keys`: the screenshots with at least
 * one of them, only those messages' boxes, and the assets those screenshots' renders link to.
 * `readRender` reads a render's HTML by its path in the capture. The manifest's own `keys` stay
 * whole, because the renders' markers number messages by their place in that list.
 */
export const splitManifest = async (manifest, keys, readRender) => {
  const screenshots = manifest.screenshots
    .map((shot) => ({ ...shot, messages: shot.messages.filter(({ key }) => keys.has(key)) }))
    .filter((shot) => shot.messages.length > 0)
  const renders = await Promise.all(
    screenshots.flatMap((shot) => (shot.render ? [readRender(shot.render.file)] : [])),
  )
  const assets = manifest.assets.filter((path) => renders.some((html) => html.includes(path)))
  return { ...manifest, assets, screenshots }
}
