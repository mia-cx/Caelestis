---
title: Set up your server for a group
order: 6
---

Take a freshly installed server to a group painting on it: connect as administrator, share a first template, give it your group's name and invite painters. You need the server running, and the [administrator token](#bootstrap-administrator-token) you set while installing it.

Painters on other devices need an address they can reach. On Docker or Kubernetes, [give the server an HTTPS address](Let-your-group-reach-it) first, then use that address below. On Cloudflare, use the backend Worker's `workers.dev` address. `http://localhost:3000` is fine for trying things on the server machine alone, but invites made with it won't work for anyone else.

## Connect from Wplace

1. On Wplace, open the Caelestis panel. Choose **Settings** at the foot of the panel rail, then **Servers**.
2. Enter your server's address and click **Add**.
3. Click the server's name to open its page. Paste your `ADMIN_TOKEN` into **Access token** and click **Connect**.

The status line under the token reads **Your token can change this server.**, and the button now reads **Update**. Your server now appears in the panel's template list, beside **Local**. To manage tokens, go back to **Servers** and click the server's name again: **Access tokens** shows below the token field.

<!-- capture: Two crops of Settings → Servers, current pixel UI. First: the server's page before connecting, with a masked token typed into Access token and the Connect button. Second: the same page reopened after connecting, with the Update button, the status "Your token can change this server." and the Access tokens section below it. -->

[Join your group's server](Join-your-groups-server) shows the same screens from a painter's side.

## Share a first template

A template you create or copy to the server stays hidden from painters until you publish it. A backup ZIP is the exception: **Import template** publishes every template in it that was published when it was saved. To review those first, import the ZIP under **Local** and copy templates to the server one at a time.

1. In the panel's template list, open your server's menu: right-click its row, or click its **⋮** button.
2. Choose **Create from image** to make a template from a picture, or **Import template** for a file you already have. To use a template from your own library instead, open that template's menu under **Local** and choose **Copy to a server**.
3. Open the new template's menu on the server and choose **Publish**, unless the import already published it.
4. Reload the dashboard. The template appears there.

[Share and publish artwork](Share-and-publish-artwork) covers folders, replacing artwork and unpublishing.

## Set up the dashboard for your group

1. Open your server's menu in the template list and choose **Edit server details**.

   <!-- capture: The panel's template list with the server's menu open and Edit server details highlighted, connected as admin. Current pixel UI, cropped to the template list and the menu. -->

2. Set **Name**, **Description**, **Home page copy** and **Discord invite**. The Discord invite adds a join button to the dashboard header.
3. Set **Logo text**, or upload a **Logo image**. **Link preview image** is the picture Discord and other apps show for links to the dashboard.
4. Click **Save details**.

   ![Edit server details with a name, description, home page copy, logo text and the logo and link preview uploads.](images/self-hosting/edit-server-details.png)

The dashboard header shows your logo image. Without one, it shows your logo text, and without that, the name. The name also titles the browser tab, and the home page copy shows above the template folders.

A link to a published template shows an animated preview in Discord and other apps. The server renders each template's preview again once a day.

The dashboard also opens these guides at `/docs`, for example `https://caelestis.example.com/docs`, so you can point painters there.

<!-- capture: The dashboard home page after Save details, on a server with logo text set and no logo image: the logo text and the Join on Discord button in the current header (with Install Caelestis), the home page copy, and one published template below. No active warning banner. Desktop width. -->

## Invite painters

Give each painter their own **Report** token, so you can take one back without affecting the others.

1. In **Settings → Servers**, open your server's page while connected as administrator.
2. Under **Access tokens**, type the painter's name as the label, keep **Report** selected and click **Create**.
3. In the **Access token created** dialog, click **Copy invite link** and send the link to that painter privately.

The painter opens the link in a browser with Caelestis installed, and it connects them. Send them the dashboard address too, for following progress outside Wplace. [Invite painters](Invite-painters) covers the token scopes and taking an invite back.

To check the result, open the invite link yourself in a second browser or on your phone. The published template should appear in its template list.

## Bootstrap administrator token

`ADMIN_TOKEN` is the first administrator credential, set in the deployment: `.env` on Docker, the server Secret on Kubernetes, a Worker secret on Cloudflare. The Docker stack refuses to start without it. The token list shows it as **admin · set in the server's environment**, with no delete button, because only the deployment can change it.

To replace it, set a new value and restart the backend:

- **Docker:** change `ADMIN_TOKEN` in `.env`, then run `docker compose up -d --wait --no-deps --pull never backend`, adding any `-f` files your stack uses.
- **Kubernetes:** change `ADMIN_TOKEN` in the server Secret, then run `kubectl -n caelestis rollout restart deployment/caelestis-caelestis`.
- **Cloudflare:** run `pnpm --dir apps/backend exec wrangler secret put ADMIN_TOKEN --config wrangler.self-hosted.toml` and paste the new value.

Then connect Caelestis on Wplace again with the new value.

## Dashboard read token

`CAELESTIS_READ_TOKEN` is the dashboard's own credential for reading from the backend. It must be a **Read** token, different from `ADMIN_TOKEN`. On Docker and Kubernetes, the backend registers it on first start as **Built-in frontend**. On Cloudflare, you created it as **Dashboard**.

On Docker and Kubernetes, the backend refuses to start while `CAELESTIS_READ_TOKEN` names a revoked token. On Cloudflare, the dashboard stops loading instead. So to replace it, create the new token first:

1. Create a new **Read** token on the server's page and copy it.
2. Set `CAELESTIS_READ_TOKEN` to the new value and restart:
   - **Docker:** change it in `.env`, then run `docker compose up -d --wait --no-deps --pull never backend frontend`, adding any `-f` files your stack uses.
   - **Kubernetes:** change it in the server Secret, then run `kubectl -n caelestis rollout restart deployment/caelestis-caelestis`.
   - **Cloudflare:** run `pnpm --dir apps/frontend exec wrangler secret put CAELESTIS_READ_TOKEN --config wrangler.self-hosted.toml` and paste the new value.
3. Check that the dashboard loads, then delete the old token from the list.

If you deleted the old token first: on Docker and Kubernetes the backend has stopped, so set `CAELESTIS_READ_TOKEN` to another active **Read** token and restart both, as in step 2. On Cloudflare the backend still runs, so create a new **Read** token and follow steps 2 and 3.

## Open access

By default, only people with a token can connect Caelestis to your server. Set `OPEN_ACCESS` to `true` to let anyone with the address read published templates and progress without a token. Painting reports and administration still need a token.

Set it in `.env` on Docker, `server.openAccess` in the Helm values, or `vars.OPEN_ACCESS` in the backend's Cloudflare config, then restart or redeploy the backend.
