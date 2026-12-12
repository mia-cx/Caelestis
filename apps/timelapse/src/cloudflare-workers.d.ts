declare module 'cloudflare:workers' {
  /** The Worker bindings, from wrangler.toml. */
  export const env: {
    /** The published timelapse (format 4: manifests and packs), keyed by bucket key. */
    TIMELAPSE: TimelapseBucket
  }

  /**
   * The part of the R2 binding the data route uses, in DOM types. `@cloudflare/workers-types`
   * declares its own Headers and ReadableStream, which clash with SvelteKit's.
   */
  interface TimelapseBucket {
    get(
      key: string,
      options: { onlyIf: Headers; range: Headers },
    ): Promise<{
      httpEtag: string
      httpMetadata?: { contentType?: string; cacheControl?: string }
      size: number
      /** The part of the object the body holds, when the request asked for a range. */
      range?: { offset?: number; length?: number } | { suffix: number }
      /** Missing when `onlyIf` already names this version. */
      body?: ReadableStream
    } | null>
  }
}
