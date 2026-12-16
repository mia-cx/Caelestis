import type {
  IncomingRequestCfProperties,
  RequestInitCfProperties,
} from '@cloudflare/workers-types'

declare global {
  /** The player's folder, `/player/<hash>`, as `pnpm player` built it (vite.config.ts). */
  const __PLAYER__: string

  interface Request {
    /** Cloudflare's facts about a request the Worker serves, such as the visitor's country. */
    readonly cf?: IncomingRequestCfProperties
  }

  interface RequestInit {
    /** How Cloudflare handles a request the Worker makes, such as how long to cache it. */
    cf?: RequestInitCfProperties
  }

  interface CacheStorage {
    /** The data centre's cache, in a Worker. */
    readonly default: Cache
  }
}
