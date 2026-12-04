/**
 * The extension's own custom elements (@caelestis/ui/elements), loaded on demand so the homepage's
 * first paint does not wait for them. They draw in Wplace's pixel style with Pixelarticons, as the
 * userscript does over Wplace's game UI; app.css maps the site's palette onto their tokens.
 */
let loading: Promise<void> | undefined

export const loadElements = (): Promise<void> =>
  (loading ??= import('@caelestis/ui/elements').then((ui) => {
    ui.useIconSet('pixel')
    ui.registerCaelestisUi()
  }))
