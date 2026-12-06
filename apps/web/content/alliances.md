---
title: Coordinate your Wplace alliance
description: Run a Wplace alliance from one Caelestis server, with shared templates, live drafts and claims, progress and timelapses on the web, and an invite link per painter.
---

Caelestis gives a Wplace alliance one shared server. You put the artwork in its folders, and every member who connects sees the same templates on Wplace. Members can see where the others are looking and what they have drafted, and can claim the area they plan to paint. The dashboard shows each artwork's progress and timelapse in any browser. You can use the official server at caelest.is or run your own. Caelestis is free and open source.

## Share templates from one server

An administrator adds artwork to the server's folders, from an image, a Blue Marble JSON export or a `.wplace` file. Painters connect once, and the server's templates appear under its name in their template panel.

- **Publish** and **Unpublish** decide what members see. Only administrators see unpublished artwork and its source image, so you can prepare the next piece before you show it.
- A template can be up to 64 megapixels.
- Server folders also work inside your alliance's headquarters, avatar and banner editors, so the alliance's own canvases get the same shared templates.

Read [Templates](/docs/use-caelestis/templates/) and [Alliance canvases](/docs/use-caelestis/alliance-canvases/).

## See where your members paint

With **Share where I am** on, each painter shares their viewport and their unsubmitted draft pixels while their tab is open. Members with **Show other painters** on see those viewports and drafts on the map, live. The Painters drawer lists the people near you, and a button beside each name flies you to where they are.

Claims tell everyone which area is taken:

- **For this session.** While sharing where they are, with Wplace's paint drawer open, a painter can hold Ctrl and drag a rectangle. It clears when the painter closes the drawer or the tab.
- **Region claims.** A painter with a report or administrator token draws the area they plan to paint, with shape, pen, brush, lasso and selection tools, and saves it. A saved claim expires after 30 days unless its owner renews it by connecting.

![The claim editor over a Wplace artwork, with its drawing tools on the left and Save claims at the top.](images/alliances/claim-editor.webp)

An administrator can ban a griefer from the Painters drawer. The ban covers their Wplace account and the browser they connected from, and they stop seeing anyone's viewport or draft.

Each painter chooses what they share. **Report my activity**, **Share tiles** and **Share where I am** are separate switches in Settings. Read [Progress and collaboration](/docs/use-caelestis/progress-and-collaboration/).

## Watch progress and timelapses on the web

The dashboard shows your server's published artwork outside Wplace, so members can check on it from any browser. A shared link previews in Discord, with a timelapse where the server has one.

- **Timelapse.** Play back any template or folder, or drag the timeline to a date. The progress chart's playhead moves with it.
- **Progress and pace.** See correct and mismatched pixels over time, pace over windows from 30 minutes to 30 days, and a completion estimate.
- **Colours.** **Progress by colour** sorts the colours by how many pixels still need them, so you know which colours to ask for.
- **Contributions.** A leaderboard and a daily heatmap of reported placements, for everyone or for one painter.

![A folder timelapse paused on 31 October, with the progress and pace chart's playhead at the same date.](images/alliances/timelapse.webp)

Progress comes from the pixels observed on the canvas, so it counts paint from people who don't use Caelestis too. Paint reports say who placed which pixels. An administrator can mark a template **Finished**, which also freezes its timelapse, and grief warnings flag when correct pixels start disappearing. Read [Dashboard](/docs/use-caelestis/dashboard/).

## Hand out access with tokens and invite links

Each token gives access to one server, at one of three levels:

| Token | What it allows | Give it to |
| --- | --- | --- |
| **Read** | See published templates and progress | A dashboard or a viewer |
| **Report** | Read, plus paint reports, presence, favourites and your own claims | Painters |
| **Admin** | Report, plus managing templates, unpublished artwork and tokens | The people who run the alliance's art |

When you create a token, Caelestis also gives you an invite link. A painter opens it in a browser with Caelestis installed, and Wplace opens already connected. Label each token with the person it's for. If a token leaks, delete it in **Access tokens** and it stops working. The reports it already sent stay.

![The Access token created dialog for Madeline, with Copy token and Copy invite link.](images/alliances/invite-link.webp)

Read [Authentication and tokens](/docs/run-a-server/authentication-and-tokens/).

## Get a server

| | Official server | Your own server |
| --- | --- | --- |
| Setup | :yes: Nothing to run | :no: A server and an HTTPS address |
| Dashboard | [caelest.is/frontend](https://caelest.is/frontend/) | Your address, name, logo and Discord button |
| Members' data | :unknown: [CHECK] Who runs it, its policy | :yes: You decide what it keeps |
| Tokens | :unknown: [CHECK] How an alliance joins | :yes: You make every one |

A self-hosted server runs with Docker and SQLite out of the box, or on PostgreSQL, S3 storage, Kubernetes with Helm, or Cloudflare Workers. Your dashboard is public to anyone who can reach its address unless you restrict it at your proxy. Read [Run your own Caelestis server](/self-host/) or the [self-hosting guide](/docs/run-a-server/self-hosting/).

## What to know first

- Tokens belong to the server, not to a person. Painters can pass a token on, and a ban never revokes one, so give each member their own and delete it when they leave.
- Every member needs Caelestis installed to see the shared templates and drafts. On iPhone and iPad it runs as a userscript through the Userscripts app.

To compare Caelestis with other Wplace overlays, see [the comparison](/compare/).

## Start

1. Install Caelestis from the [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/), or get [the userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) for other browsers. The [install guide](/docs/start-here/install/) covers each one.
2. [Connect to a server](/docs/start-here/connect-to-a-server/) with your administrator token, or [set up your own](/self-host/).
3. Create a Report token for each member and send them its invite link.
