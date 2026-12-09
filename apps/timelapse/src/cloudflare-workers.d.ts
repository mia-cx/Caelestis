declare module 'cloudflare:workers' {
  /** The Worker bindings, from wrangler.toml. */
  export const env: {
    /** The timelapse files `wpa-encode` writes, keyed by their path in its output. */
    TIMELAPSE: TimelapseBucket
  }

  /**
   * The part of the R2 binding the data route uses, in DOM types. `@cloudflare/workers-types`
   * declares its own Headers and ReadableStream, which clash with SvelteKit's.
   */
  interface TimelapseBucket {
    get(
      key: string,
      options: { onlyIf: Headers },
    ): Promise<{
      httpEtag: string
      httpMetadata?: { contentType?: string }
      /** Missing when `onlyIf` already names this version. */
      body?: ReadableStream
    } | null>
  }
}
