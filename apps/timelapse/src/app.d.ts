import type { IncomingRequestCfProperties } from '@cloudflare/workers-types'

declare global {
  interface Request {
    /** Cloudflare's facts about a request the Worker serves, such as the visitor's country. */
    readonly cf?: IncomingRequestCfProperties
  }
}
