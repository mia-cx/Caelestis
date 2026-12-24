// Modules the Worker's runtime provides, declared outside app.d.ts, which is a module itself.

/** A wasm module, compiled: workerd imports `.wasm` files as one. */
declare module '*.wasm' {
  const module: WebAssembly.Module
  export default module
}

/** The Worker's runtime APIs this app uses; the Cloudflare adapter stands in for them in dev. */
declare module 'cloudflare:workers' {
  /** Keeps the Worker running after its response until `promise` settles. */
  export function waitUntil(promise: Promise<unknown>): void
  /** The Worker's vars (wrangler.toml). */
  export const env: {
    /** `X-Robots-Tag` for every response the Worker sends; staging's is `noindex`. */
    ROBOTS?: string
    /** The Cloudflare Access team, such as `https://example.cloudflareaccess.com`, and the
     * admin application's audience tag. Without both, /admin lets nobody in. */
    ACCESS_TEAM?: string
    ACCESS_AUD?: string
    /** The secret the recorder sends. Without it, /recorder answers nobody. */
    RECORDER_TOKEN?: string
    /** The store's own types: the ones Cloudflare works out for a call turn pairs into arrays. */
    WATCHES?: Pick<import('@cloudflare/workers-types').DurableObjectNamespace, 'idFromName'> & {
      get: (
        id: import('@cloudflare/workers-types').DurableObjectId,
      ) => import('./lib/server/watches.ts').Store
    }
  }
  /** A Durable Object the Worker exports (worker.js). */
  export const DurableObject: typeof import('@cloudflare/workers-types').CloudflareWorkersModule.DurableObject
}
