---
title: Troubleshooting
order: 3
aliases:
  - use-caelestis/troubleshooting
---

Find what you see below, then try its checks in order. If you run the server yourself, see [Server troubleshooting](Server-troubleshooting).

## The Caelestis button is missing

The Caelestis button is a moon in the bottom-right corner of the Wplace map, beside **Favorite places**.

1. Check that Caelestis is on in your browser's extensions. With the userscript, check that both your userscript manager and its Caelestis script are on.
2. On a Chromium browser with the userscript, open your manager's extension details and turn on **Allow user scripts**, as [Install Caelestis](Install#install-the-userscript) shows.
3. With the Caelestis app for iPhone or iPad, open **Settings → Apps → Safari → Extensions → Caelestis**, turn on **Allow Extension**, and set `wplace.live` to **Allow**. On a Mac, turn Caelestis on in Safari's **Settings → Extensions** and allow it on `wplace.live`.
4. Reload [Wplace](https://wplace.live).

## A control or menu action is missing

1. Open **Settings → Features** and check that its feature is on. A feature that is off takes its controls and shortcuts with it.
2. Open [Edit layout](Arrange-your-controls#edit-layout) and look in the **Hidden** tray. A hidden control comes back when you drag it to a dock.
3. Check your version in **Settings → About**. The extension waits for store approval, so it can be a version behind the userscript on GitHub. See [Keep Caelestis up to date](Keep-Caelestis-up-to-date).
4. For an action on a server template, check your token. Most of them need an **Admin** token. **Settings → Servers** shows each server's backend version, and an old server can lack newer actions.

Edit layout finds some of Wplace's own controls by their English labels. When Wplace runs in another language, Edit layout can't move those controls, and they stay where Wplace puts them.

## My template doesn't show

1. Check the eye on the template's row, and on its folder and the **Local** or server row above it. Any of them can hide it.
2. Choose **Fly to** on its row to go where it is.
3. Check that no visible template below it in the list covers the same pixels. Where templates overlap, the one lower in the list is on top, and only it draws there and counts those pixels. See [Organise your library](Organise-your-library#choose-which-template-is-on-top).
4. Check that you're on the right canvas. World-map templates don't show in an alliance editor, and alliance templates don't show on the world map.

A server template that a member can't find at all is probably unpublished. Ask the group lead to [publish it](Share-and-publish-artwork).

## Wplace's art disappeared

**Hide art outside templates** is on. Choose **Show art outside templates** on the panel rail to bring the art back. See [Make the overlay readable](Make-the-overlay-readable#hide-surrounding-art).

To see the map without your templates for a moment, hold `G`.

## An invite link does nothing

When Caelestis reads an invite link, it always shows a message. If you see none, Caelestis didn't see the link:

- Apps such as Discord, especially on phones, open links in their own built-in browser, which has no Caelestis. Copy the link into the address bar of the browser where you installed Caelestis.
- A link opened before you installed Caelestis does nothing. Check for the moon on the map, then open the link again.
- A link cut short when it was copied doesn't work. Ask for the link again and copy all of it.

If a message appears:

| Message | What to do |
| --- | --- |
| **That invite link isn't valid.** | The link is damaged. Ask for a new one. |
| **… didn't accept the invite's token.** | The server no longer knows that token. Ask its owner for a new invite. |
| **Could not reach …** | The server is offline or its address is wrong. Try again later, or tell its owner. |
| **Still connecting to … Open the invite again in a moment.** | Wait a few seconds, then open the link again. |
| **Already connected to 32 servers. Disconnect one first.** | Open **Settings → Servers**, click a server you don't use and choose **Disconnect**. Then open the link again. |
| **Already connected to …** | Nothing to do. You're connected. |

To connect without a link, see [Join your group's server](Join-your-groups-server).

## A server will not connect

Check the address in **Settings → Servers**. Caelestis adds `/backend` to a plain site address, such as `https://templates.example.org`. If the address you were given already ends in a path, such as `/backend`, enter it exactly as given.

A **token** badge on the server's row means the server wants an access token. Ask its owner for one. Click the server's name, paste the token and click **Connect**.

![Settings → Servers with a token badge on the Moonlit Pixels row.](images/servers/join-server-listed.png) ![The server page with an empty Access token field, Connect, and "This server needs an access token from whoever runs it."](images/servers/server-needs-token.png)

To paint with the group, you need a **Report** or **Admin** token. A **Read** token only lets you view.

If templates load but painters and live updates never appear, the server's proxy may not forward live connections. Ask the owner to check its HTTPS and WebSocket setup in [Let your group reach it](Let-your-group-reach-it).

## The dashboard says it cannot reach the server

Click **Retry**. If the dashboard shows a server or token control at the foot of the page, check that connection. If it still fails, tell the server's owner. They can follow [Server troubleshooting](Server-troubleshooting#the-dashboard-says-it-cannot-reach-the-server).

## My old dashboard link

The official dashboard moved from `caelestis.mia.cx` to [caelest.is/frontend](https://caelest.is/frontend/). Old links still work and open the same page at the new address.

When you open an old link, your browser carries over the server, token and view settings you saved at the old address. Settings already saved at the new address win. The server and its token move together: if the new address already has a server saved, it keeps that server and its own token.

## Progress looks stale

1. Click **Reload tiles** in the panel header to load the map under your templates again.
2. Check **Settings → Privacy and sharing**. **Share tiles** lets the server count what you see. The server also checks Wplace when artwork changes or goes public, then every six hours.
3. For missing contributions, check **Report my activity** and make sure your token is **Report** or **Admin**. Check the clock on your device too. The server skips a paint if its time is more than 30 seconds ahead of the server's, or if Wplace accepted only part of it.

If the graph is up to date but the [timelapse](Dashboard#watch-a-timelapse) looks old, check the time beside the player. Wplace Museum records the map separately.

A [coverage gap](Glossary#coverage-gap) means part of the template hasn't been observed yet. It doesn't mean that part is finished.

## Painters or claims are missing

Work through the checks on both sides. The server finds painters near each painter's viewport, so you need to share yours to see anyone.

**Both of you:**

- **Share where I am** is on in **Settings → Privacy and sharing**.
- Your Wplace tab is in front. A hidden tab stops sharing its viewport and drafts. Its quick claims stay until the paint drawer or the tab closes.
- You're connected to the same server. If you connect to several, they're all for the same [season](Glossary#season).
- You're on the world map. Alliance canvases have no painters or claims.

**You, to see them:**

- **Show other painters** is on in **Settings → Other painters**, or press `Q`. **Show painters' viewports** and **Show region claims** are on too.
- **Claims only while painting** is off, or Wplace's paint drawer is open. With it on, claims stay hidden until you open the drawer.
- **Other painters** and **Claims** are on in **Settings → Features**.

The Painters drawer counts and lists only painters near your viewport. To find a teammate elsewhere, pan towards them.

To create a claim, you need to be signed in to Wplace, on the world map, connected to a server that supports painters, with a **Report** or **Admin** token. If something is missing, Caelestis says which. A saved claim expires after 30 days without renewal from its owner's connection. See [See other painters and claim areas](See-other-painters-and-claim-areas).

## Report a bug

1. Open **Settings → About → Diagnostics** and turn on **Debug logging**.
2. Reproduce the problem, then copy the relevant lines from the browser console.
3. Turn **Debug logging** off again.
4. [Open a bug report](https://github.com/mia-cx/Caelestis/issues/new/choose) with your Caelestis version from **Settings → About**, your browser, the steps, what you expected and what happened.

Remove tokens and private data before you post. A focused screenshot or short recording helps when the problem is visual.
