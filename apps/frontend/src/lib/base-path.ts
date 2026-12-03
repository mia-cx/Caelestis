import { READ_PROXY } from './deployment.js'

declare const __CAELESTIS_BASE_PATH__: string

/**
 * The path this build serves under: `/frontend` for the official dashboard, empty when
 * self-hosted. Links to routes use `resolve()` from `$app/paths`; this covers the rest.
 */
export const BASE_PATH = __CAELESTIS_BASE_PATH__

/** The credentialed read proxy as the browser reaches it. */
export const READ_PROXY_PATH = `${BASE_PATH}${READ_PROXY}`
