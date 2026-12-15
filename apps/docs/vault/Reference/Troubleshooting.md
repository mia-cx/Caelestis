---
title: Troubleshooting
order: 3
aliases:
  - use-caelestis/troubleshooting
---

<!-- story: As a painter, I want to fix a control, connection or progress count that looks wrong, so that I can keep painting. -->
<!-- findings: F-TR1, F-TR2, F-TR4, F-TR5, N57, N58, A52, A53 -->

Use these checks when a control, connection or progress count looks wrong.

## The Caelestis button is missing

1. Check your browser's extensions for Caelestis. If you use the userscript, check that your manager and its Caelestis script are both enabled.
2. Reload [Wplace](https://wplace.live) and look for the moon among the map controls.

On Chromium browsers, check whether your manager requires **Allow user scripts** or extension developer mode. Follow the manager's browser-specific instructions in [Install Caelestis](Install).

## A menu action is missing

First check that the feature is on in **Settings → Features**, and that [Edit layout](Arrange-your-controls#edit-layout) hasn't moved the control to **Hidden**. Then check your Caelestis version in **Settings → About**. For server actions, open **Settings → Servers** to see the backend version beside the server's name, and check your token scope. Store approval can put the extension and the GitHub userscript on different versions.

## An invite link does nothing

Every invite link shows a message when Caelestis reads it. With no message, the page that opened has no Caelestis: open the link in the browser where Caelestis is installed, not an app's built-in browser. Check for the moon among the map controls first. See [Connect to a server](Join-your-groups-server).

**Didn't accept the invite's token** means the server no longer knows that token. Ask its owner for a new invite.

## A server will not connect

Check the address in **Settings → Servers**. A normal site address gets `/backend` added automatically. If the address already ends in a path, such as `/backend`, keep it as given.

A **token** badge means the server wants an access token. Ask its owner for one, click the server's name, paste the token and click **Connect**.

![The token field and Connect button for a server requiring authentication.](images/settings/connection-enter-token.png)

Use **Report** or **Admin** for painting reports, presence, and claims. **Read** only grants read access.

For a remote server, use HTTPS. The proxy must forward WebSocket upgrades. If HTTP data loads but live updates fail, ask the owner to check that proxy configuration.

## The dashboard says it cannot reach the server

Click **Retry**. If the dashboard offers a server or token control in the footer, check that connection. For a dashboard using a private backend credential, the owner should check the frontend's backend address or Worker binding and `CAELESTIS_READ_TOKEN`. A missing or revoked read token prevents backend reads.

## Progress looks stale

Click **Reload tiles** in the panel header to refresh the canvas under your templates. The server measures progress from observed tiles. A change can appear on Wplace before the server records it.

For shared progress, check **Share tiles**. If your contribution is missing, check **Report my activity**. Also check that your token allows reporting.

A coverage gap means some pixels have not been observed. It is not evidence that the artwork is complete.

## Painters or claims are missing

On the sending tab, check **Share where I am**. On the receiving tab, check **Show other painters** and the separate viewport and claim switches.

The Painters drawer lists people near your viewport. Its online total can include people elsewhere on the same server.

Creating claims requires a Wplace login, a server with painter presence, and a report or administrator token. Claims expire after 30 days without renewal from an authenticated owner connection.

## Report a bug

[Open a bug report](https://github.com/mia-cx/Caelestis/issues/new/choose) with the version, browser, steps, expected result, and actual result.

For problems on Wplace, enable **Settings → About → Diagnostics → Debug logging**, reproduce the issue, and collect the relevant console output.

![The Debug logging switch.](images/settings/diagnostics.png)

Remove tokens and private data before posting. A focused screenshot or short recording helps when the problem is visual.
