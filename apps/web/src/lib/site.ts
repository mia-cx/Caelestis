/** Where the site and its neighbours live, and the store listings it sends people to. */

declare const __CAELESTIS_SITE_URL__: string
declare const __CAELESTIS_ARCHIVE_URL__: string

/** This build's origin: caelest.is, or staging.caelest.is for staging's build (`CAELESTIS_SITE_URL`). */
export const SITE_URL = __CAELESTIS_SITE_URL__
export const SITE_NAME = 'Caelestis'

export const DOCS_PATH = '/docs/'
export const DASHBOARD_PATH = '/frontend/'
export const ARCHIVE_PATH = '/archive/'
/** The standalone archive player: archive.caelest.is in production, or staging.archive.caelest.is in staging builds. */
export const ARCHIVE_URL = __CAELESTIS_ARCHIVE_URL__

export const STORES = {
  chrome: 'https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb',
  firefox: 'https://addons.mozilla.org/en-US/firefox/addon/caelestis/',
} as const

export const INSTALL_GUIDE = `${DOCS_PATH}start-here/install/`
export const GITHUB_URL = 'https://github.com/mia-cx/Caelestis'
export const DISCORD_URL = 'https://discord.gg/b7gQFHhQkk'
