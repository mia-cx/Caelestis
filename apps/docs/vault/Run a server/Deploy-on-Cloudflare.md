---
title: Deploy on Cloudflare
order: 3
---

Run a Caelestis server on Cloudflare, with no machine of your own to keep running. You deploy two Workers to your account: the backend, which painters connect Caelestis to, and the dashboard. Both get HTTPS addresses on `workers.dev`.

## Requirements

- A Cloudflare account on the **Workers Paid** plan. Share images take up to five minutes of processing time to render, longer than the free plan allows. The backend also uses D1, R2, Durable Objects, Queues and Analytics Engine.
- Git.
- [Node.js 24](https://nodejs.org/). It includes Corepack, which installs the pnpm version the repository asks for, so you don't install pnpm yourself. It also includes `npx`.
- `openssl` to generate tokens. macOS and Linux include it. On Windows, run the commands in Git Bash, which comes with Git.

You don't need a fork of the repository unless you plan to change the code.

## 1. Download and build

~~~sh
git clone https://github.com/mia-cx/Caelestis.git
cd Caelestis
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @caelestis/backend... build
~~~

Run every later command from this `Caelestis` folder.

## 2. Sign in and create storage

~~~sh
pnpm --dir apps/backend exec wrangler login
pnpm --dir apps/frontend exec cf auth login
~~~

Approve both sign-ins in your browser, with the account that will own the server. Wrangler deploys the backend, and the Cloudflare CLI (`cf`) deploys the dashboard.

Create the database, the bucket and the queue. These commands use `my-caelestis` as a name prefix. Any prefix works, as long as you use the same names in step 3.

~~~sh
pnpm --dir apps/backend exec wrangler d1 create my-caelestis
pnpm --dir apps/backend exec wrangler r2 bucket create my-caelestis-blobs
pnpm --dir apps/backend exec wrangler queues create my-caelestis-social-refresh
~~~

Copy the `database_id` the first command prints. The queue lets the backend refresh the share images of published templates once a day.

## 3. Configure both Workers

Copy the two self-hosting example configs. Use these copies, not the plain `wrangler.toml` and `cloudflare.config.ts` files: those deploy the official Caelestis site and won't work in your account.

~~~sh
cp apps/backend/wrangler.self-hosted.example.toml apps/backend/wrangler.self-hosted.toml
cp apps/frontend/cloudflare.self-hosted.example.ts apps/frontend/cloudflare.self-hosted.ts
npx --yes uuid@latest v7
~~~

The last command prints a new ID for your server. Open `apps/backend/wrangler.self-hosted.toml` and set:

| Field | Value |
| --- | --- |
| `name` | `my-caelestis-backend` |
| R2 `bucket_name` | `my-caelestis-blobs` |
| D1 `database_name` | `my-caelestis` |
| D1 `database_id` | The ID from step 2. |
| Analytics Engine `dataset` | A name for this server, such as `my_caelestis_metrics`. |
| `queue` under both `queues.producers` and `queues.consumers` | `my-caelestis-social-refresh` |
| `vars.SERVER_ID` | The ID you just generated. |
| `vars.SERVER_NAME` | The name painters see, such as your group's name. |
| `vars.SEASON` | Leave it at `"0"`, the canvas [season](Glossary#season) Wplace runs today. |

Leave everything else as it is, including the Durable Object bindings, the `migrations` entries and the cron triggers.

Then open `apps/frontend/cloudflare.self-hosted.ts` and point it at the same backend and bucket:

| Field | Value |
| --- | --- |
| `name` | `my-caelestis-frontend` |
| `backend` | The backend Worker's name, `my-caelestis-backend`. |
| `bucket` | `my-caelestis-blobs` |

Both Workers get a `workers.dev` address, so you don't need a custom domain.

## 4. Deploy the backend

Generate an administrator token and keep it somewhere private. Anyone with it controls the server.

~~~sh
openssl rand -hex 32
~~~

Store it as a Worker secret. Wrangler asks you to paste it.

~~~sh
pnpm --dir apps/backend exec wrangler secret put ADMIN_TOKEN --config wrangler.self-hosted.toml
~~~

If Wrangler offers to create the Worker, accept. Then set up the database and deploy:

~~~sh
pnpm --dir apps/backend exec wrangler d1 migrations apply DB --remote --config wrangler.self-hosted.toml
pnpm --dir apps/backend exec wrangler deploy --config wrangler.self-hosted.toml
~~~

Copy the backend's `https://…workers.dev` address from the output. This is the address painters connect Caelestis to.

## 5. Create the dashboard token

The dashboard needs its own read-only token. Create it in Caelestis on Wplace:

1. Open the Caelestis panel, choose **Settings**, then **Servers**.
2. Paste the backend's `workers.dev` address and click **Add**.
3. Click the server's name to open its page. Paste the administrator token from step 4 and click **Connect**. The line below reads **Your token can change this server.**
4. Go back to **Servers** and click the server's name again. **Access tokens** now shows below the token field.
5. Under **Access tokens**, type `Dashboard` as the label, choose **Read**, and click **Create**.
6. In the **Access token created** dialog, click **Copy token** before you close it. Caelestis shows a token only once.

![The server page connected as admin, with Dashboard typed as the new token's label, Read selected and Create outlined.](images/self-hosting/create-dashboard-token.png)
![The Access token created dialog for Dashboard, with the masked token, Copy token, the invite link and Done.](images/self-hosting/token-created-dashboard.png)

## 6. Deploy the dashboard

Store the copied token as the dashboard's secret. Wrangler asks you to paste it and offers to create the dashboard Worker; accept. Then build and deploy the dashboard:

~~~sh
pnpm --dir apps/backend exec wrangler secret put CAELESTIS_READ_TOKEN --config wrangler.self-hosted.toml --name my-caelestis-frontend
pnpm --filter '@caelestis/frontend^...' build
pnpm --dir apps/frontend build --mode self-hosted
pnpm --dir apps/frontend exec cf deploy --prebuilt
~~~

The `self-hosted` mode builds the dashboard from your `cloudflare.self-hosted.ts`. Open the frontend address `cf` prints. A new server shows **No templates yet**.

![A brand-new server's dashboard: the header with Install Caelestis and No templates yet.](images/dashboard/empty-server.png)

The dashboard reads from the backend through a direct link between the two Workers, using its read token. Painters never see that token.

You're already connected as administrator, so go on from [Share a first template](Set-up-your-server-for-a-group#share-a-first-template) in Set up your server for a group. Use the backend's `workers.dev` address when you invite painters, and share the frontend's address for the dashboard.
