// Modules the Worker's runtime provides, declared outside app.d.ts, which is a module itself.

/** A wasm module, compiled: workerd imports `.wasm` files as one. */
declare module '*.wasm' {
  const module: WebAssembly.Module
  export default module
}

/** The reference Encrypted Content-Encoding (RFC 8188), which reads pushes as a browser would
 * in tests. Only the part they use. */
declare module 'http_ece' {
  import type { ECDH } from 'node:crypto'
  export function decrypt(
    buffer: Buffer,
    params: { version: 'aes128gcm'; privateKey: ECDH; authSecret: string },
  ): Buffer
}

/** The Worker's runtime APIs this app uses; the Cloudflare adapter stands in for them in dev. */
declare module 'cloudflare:workers' {
  import type { KVNamespace } from '@cloudflare/workers-types'

  /** Keeps the Worker running after its response until `promise` settles. */
  export function waitUntil(promise: Promise<unknown>): void
  /** The Worker's bindings, vars and secrets (wrangler.toml). */
  export const env: {
    /** `X-Robots-Tag` for every response the Worker sends; staging's is `noindex`. */
    ROBOTS?: string
    /** Browsers subscribed to Wplace event notifications, keyed by their endpoint's hash. */
    PUSH: KVNamespace
    /** The VAPID key pair the notifications are signed with, as a private JWK (a secret). */
    VAPID_PRIVATE_KEY: string
    /** The bearer token the Wplace watcher posts to `/api/notify` with (a secret). */
    NOTIFY_TOKEN?: string
  }
}
