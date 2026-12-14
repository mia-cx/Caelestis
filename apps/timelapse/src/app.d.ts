import type { IncomingRequestCfProperties } from '@cloudflare/workers-types'

declare global {
  /** The player's folder, `/player/<hash>`, as `pnpm player` built it (vite.config.ts). */
  const __PLAYER__: string

  interface Request {
    /** Cloudflare's facts about a request the Worker serves, such as the visitor's country. */
    readonly cf?: IncomingRequestCfProperties
  }
}
