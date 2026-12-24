/**
 * Bindings that are secrets rather than vars.
 *
 * `wrangler types` regenerates `worker-configuration.d.ts` from `wrangler.toml`, and secrets are not
 * declared there — they are set with `wrangler secret put`. Declaring them here keeps them typed
 * without hand-editing a generated file that the next `wrangler types` would overwrite.
 *
 * `SEASON` and `OPEN_ACCESS` are `[vars]` and so *are* generated — but generated as the literal
 * types of their current values, `"0"` and `"true"`. Comparing either setting with another valid
 * deployment value is something TypeScript rejects as having no overlap, even though deployment
 * overrides are exactly why the Worker reads these as configuration. Widening them back to `string`
 * here makes those reads sound, so these declarations are load-bearing rather than duplicates of
 * the generated file. Removing them does not merely lose a docstring; it fails the build.
 */
declare namespace Cloudflare {
  interface Env {
    /**
     * The operator's bootstrap admin credential.
     *
     * Optional: it exists to mint the first real admin token, and a server that has done so can drop
     * it. When unset, no bootstrap path exists and every request must present a stored token.
     *
     * **Generate it, do not choose it: `openssl rand -base64 32`.** Every other credential here is
     * 128 CSPRNG bits and unguessable; this is the only one a human picks, and it is checked before
     * the SHA-256 and the D1 read, so a wrong guess costs an attacker one request and the server one
     * string compare. There is no rate limit in front of it. A memorable value is the cheapest way
     * into the admin surface that exists.
     *
     * `wrangler secret put ADMIN_TOKEN`
     */
    ADMIN_TOKEN?: string

    /**
     * The canvas season this deployment serves. Defaults to 0.
     *
     * `/manifest` is season-scoped and `ServerInfo` carries no season, so a client has no way to
     * discover it — a server running season 2 without this answers every manifest request with
     * season 0's, which for a fresh server is empty and looks like a bug in the userscript.
     */
    SEASON?: string

    /** `'true'` serves the read surface without a token, and makes `/server` advertise `auth: 'none'`. */
    OPEN_ACCESS?: string

    /** `'true'` serves Wplace event tools, such as capture runs, and advertises them in `/server`. */
    EVENT_SERVER?: string

    /** Runtime mount stripped before the portable app sees a request. */
    BASE_PATH?: string

    /** Dedicated hostname that also serves requests without BASE_PATH. */
    ROOT_HOST?: string

    /** `dry-run` inventories candidates; `delete` also performs fenced physical reclamation. */
    TILE_BLOB_GC_MODE?: string

    /**
     * The daily share-GIF refresh: the cron enqueues one message per published template and this
     * Worker's Queue consumer renders it. Without the binding, share images keep their first poster.
     */
    SOCIAL_REFRESH?: Queue<{ templateId: string }>

    /**
     * Seconds a restore waits before accepting records, so other isolates' cached gate reads
     * expire first. Defaults to 2. Writes never depend on it.
     */
    ARCHIVE_SETTLE_SECONDS?: string

    /** Where backfill and link previews read Wplace Museum's archive. Defaults to the museum's own CDN. */
    MUSEUM_ARCHIVE_URL?: string
  }
}

interface Env {
  readonly ADMIN_TOKEN?: string
  readonly SEASON?: string
  readonly OPEN_ACCESS?: string
  readonly EVENT_SERVER?: string
  readonly BASE_PATH?: string
  readonly ROOT_HOST?: string
  readonly TILE_BLOB_GC_MODE?: string
  readonly ARCHIVE_SETTLE_SECONDS?: string
  readonly MUSEUM_ARCHIVE_URL?: string
}

/** Replaced with the deployment Git SHA by Wrangler in production. */
declare const __CAELESTIS_DEPLOYMENT_VERSION__: string

/** Replaced with the backend package version by Wrangler in production. */
declare const __CAELESTIS_BACKEND_VERSION__: string
