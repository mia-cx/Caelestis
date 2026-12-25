# The admin page

`/admin` is the whole museum with one more tool, Watches: how often the recorder
(`tools/wplace-archive`) checks which tiles, between two times. **Check now** has it look at an
area at once.

## How it works

- **Who gets in.** Cloudflare Access asks for a login on `/admin`. The Worker also checks the token
  Access adds to each request (`src/lib/server/access.ts`), since it answers on hosts Access
  doesn't cover. Without a valid one, or while Access isn't configured, every admin route is a 404.
- **Where watches live.** One Durable Object, `Watches`, which the deploy creates.
- **The recorder** posts to `/recorder` every 10 seconds with a token: what it does goes in, what to
  follow comes back. `/recorder` is outside `/admin`, as Access would ask the recorder to log in.

## Set it up

Once per environment: `wplace.museum`, and `staging.wplace.museum` with `--env staging`.

1. In Cloudflare Zero Trust, add a self-hosted Access application for the path `admin` on the host,
   with one policy that allows only your email address. The path also covers everything under it. Copy its
   Application Audience (AUD) tag.
2. Set the Worker's secrets, from `apps/museum`:

   ```sh
   pnpm exec wrangler secret put ACCESS_TEAM     # https://<team>.cloudflareaccess.com
   pnpm exec wrangler secret put ACCESS_AUD      # the application's AUD tag
   pnpm exec wrangler secret put RECORDER_TOKEN  # openssl rand -hex 32
   ```

3. Give the recorder the same token as `WPA_MUSEUM_TOKEN`, in the secret the chart names in
   `museum.existingSecret`, then set `museum.url`.

The Worker's log says why a login was refused (`admin: refused: …`).

## Work on it

`pnpm dev` opens `/admin` without a login and keeps watches in memory. That is a constant of the dev
server, so no build has it. To run it with the recorder, use `pnpm preview` with the three secrets
in `.dev.vars` and a `[museum]` section in the recorder's config.
