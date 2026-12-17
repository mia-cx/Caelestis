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
  /** The Worker's vars (cloudflare.config.ts). */
  export const env: {
    /** `X-Robots-Tag` for every response the Worker sends; staging's is `noindex`. */
    ROBOTS?: string
  }
}
