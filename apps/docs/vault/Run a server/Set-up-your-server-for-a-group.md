---
title: Set up your server for a group
order: 5
---

<!-- story: As a self-hoster, I want to connect as administrator, publish a first template, invite painters and brand the dashboard, so that my group can start painting on my server. -->
<!-- findings: F-SH2, F-RD2, N64, N69, A58, A60 -->

## Connect from Wplace

Open the Caelestis panel on Wplace and choose **Settings** at the foot of its rail, then **Servers**.

Enter `http://localhost:3000` and click **Add**. For a server on another machine, use its public HTTPS address instead.

![The local server address beside the Add button.](images/settings/connection-add-local-address.png)

Click the server's name. Paste your `ADMIN_TOKEN` and click **Connect**.

![The token field and Connect button. The masked value is an example.](images/settings/connection-enter-token.png)

## After installation

[Connect from Wplace](Join-your-groups-server), add artwork, and create report tokens for painters. Keep the bootstrap administrator token private.

## Set up the dashboard for your group

1. In the Wplace panel, connect as an administrator. Open the server row's menu (right-click it, or use its menu button) and choose **Edit server details**.

2. Set **Name**, **Description**, **Home page copy** and **Discord invite**. The invite adds a join button to the dashboard header.
3. Set **Logo text** or upload a **Logo image**. Use **Link preview image** for the home page's share image. Click **Save details**.

   ![Edit server details with a name, description, home page copy, logo text and the logo and link preview uploads.](images/self-hosting/edit-server-details.png)

   ![The dashboard home page showing the saved name and home page copy above the template folders.](images/self-hosting/dashboard-result.png)

Before upgrading, read [Storage and backups](Back-up-restore-and-move) and [Deployment and upgrades](Update-safely).

## Bootstrap administrator token

Set `ADMIN_TOKEN` in the backend environment or Worker secrets to administer the server before issuing tokens.

This token is managed through the deployment, not the token list, so the list shows it without a delete button. The Docker and Helm setups require it. To rotate it, set a new value in `.env`, the Helm Secret or the Worker secret, then restart the backend: on Docker, `docker compose up -d --pull never backend` with any `-f` overlays your stack uses. Reconnect Caelestis on Wplace with the new value.

## Dashboard read token

`CAELESTIS_READ_TOKEN` is the frontend's private backend credential. The frontend uses it to fetch data for its visitors.

In Docker, the backend registers the configured read token on first startup. For Cloudflare, create a **Read** token and store it in the frontend Worker.

Use a different value from `ADMIN_TOKEN`. The backend refuses to start while `CAELESTIS_READ_TOKEN` names a revoked token. To rotate it, create a new **Read** token and set `CAELESTIS_READ_TOKEN` to its value. In Docker, both applications read it from `.env`, so recreate both with `docker compose up -d --pull never`, adding any `-f` overlays your stack uses. Revoke the old token only after the dashboard loads with the new one. If the backend already stopped on a revoked token, set `CAELESTIS_READ_TOKEN` to another active **Read** token and recreate both.

Anyone who can reach the dashboard can view what it serves. Protect the frontend separately if you want a private site.

## Open access

`OPEN_ACCESS=true` allows anonymous backend reads of published work. It does not allow anonymous painting reports or administration.
