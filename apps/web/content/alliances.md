---
title: Coordinate your Wplace alliance
description: Invite each painter to your Wplace alliance's Caelestis server to share templates, live drafts and claims, and watch progress and timelapses on the web.
---

Put your alliance's artwork in folders on one Caelestis server and everyone who connects sees the same templates on Wplace. You can see where the others are looking and which pixels they've drafted, and claim the bit you plan to paint.

Someone in your alliance runs the server with Docker or on Cloudflare. Open the dashboard in any browser to check each artwork's progress and watch its timelapse. Caelestis is free and open source.

## Share templates from one server

If you're an administrator, you can add an image, a Blue Marble JSON export or a `.wplace` file to the server's folders. Painters only have to connect once. After that they'll find the templates under the server's name in their template panel.

- Use **Publish** and **Unpublish** to choose what members see. Only administrators can see unpublished artwork and its source image, so you can get the next piece ready before anyone else sees it.
- A template can be up to 64 megapixels.
- You can use those same folders in the editors for your alliance's headquarters, avatar and banner, so the shared templates work on the alliance's own canvases too.

Read [Templates](https://caelest.is/docs/use-caelestis/templates/) and [Alliance canvases](/docs/use-caelestis/alliance-canvases/).

## See where your members paint

Turn on **Share where I am** to share the part of the map you're looking at and any pixels you've drafted but haven't submitted. Members with **Show other painters** on see both live on the map while your tab is open. The Painters drawer lists who's near you, and the button beside a name flies you there.

To let everyone know which bit you're taking, you can claim it.

- **For this session.** While you're sharing where you are, open Wplace's paint drawer, hold Ctrl and drag a rectangle. Closing the drawer or the tab clears the claim.
- **Region claims.** With a report or administrator token you can draw the area you plan to paint (with the shape, pen, brush, lasso and selection tools) and save it. A saved claim expires after 30 days unless its owner renews it by connecting.

![The claim editor over a Wplace artwork, with its drawing tools on the left and Save claims at the top.](images/alliances/claim-editor.webp)

If someone's griefing, an administrator can ban them from the Painters drawer. That covers their Wplace account and the browser they connected from, so they can no longer see anyone's viewport or draft.

You choose what you share. **Report my activity**, **Share tiles** and **Share where I am** each have their own switch in Settings. See [Progress and collaboration](/docs/use-caelestis/progress-and-collaboration/).

## Watch progress and timelapses on the web

You can check the server's published artwork without opening Wplace. The dashboard works in any browser, and if you share a link in Discord the preview includes a timelapse when the server has one.

- **Timelapse.** Pick any template or folder and play it back. If you drag the timeline to a date, the playhead on the progress chart moves with it.
- **Progress and pace.** See how many pixels are right or mismatched over time, how fast you're painting over windows from 30 minutes to 30 days, and when you're likely to finish.
- **Colours.** Open **Progress by colour** to see which colours to ask for. They're sorted by how many pixels still need each one.
- **Contributions.** Check the leaderboard and the daily heatmap of reported placements for everyone or just one painter.

![A folder timelapse paused on 31 October, with the progress and pace chart's playhead at the same date.](images/alliances/timelapse.webp)

Progress comes from what Caelestis sees on the canvas, so if someone paints without Caelestis their pixels still count. Paint reports tell you who placed which pixels. Grief warnings tell you when correct pixels start disappearing, and when an administrator marks a template **Finished**, its timelapse freezes too. See [Dashboard](/docs/use-caelestis/dashboard/). For timelapses of the entire shared Wplace world without setting up a server, see [the Wplace timelapse archive](/archive/).

## Hand out access with tokens and invite links

A token works on one server and you choose which of three levels of access to give it.

| Token | What it allows | Give it to |
| --- | --- | --- |
| **Read** | See published templates and progress | A dashboard or a viewer |
| **Report** | Read, plus paint reports, presence, favourites and your own claims | Painters |
| **Admin** | Report, plus managing templates, unpublished artwork and tokens | The people who run the alliance's art |

Create a token for a painter and label it with their name. Caelestis gives you an invite link too, so if they open it in a browser with Caelestis installed, Wplace opens already connected. If the token leaks, delete it in **Access tokens**. It stops working and you keep the reports it already sent.

![The Access token created dialog for Madeline, with Copy token and Copy invite link.](images/alliances/invite-link.webp)

Read [Authentication and tokens](/docs/run-a-server/authentication-and-tokens/).

## Get a server

Someone in your alliance runs the Caelestis server where your shared templates live. You get your own address, name, logo and Discord button on the dashboard, and you decide what the server keeps and who gets each token you make.

Docker with SQLite works out of the box. You can also use PostgreSQL, store artwork on S3, run on Kubernetes with Helm, or use Cloudflare Workers. Anyone who can reach the dashboard's address can see it unless you restrict access at your proxy. See [Run your own Caelestis server](/self-host/) or the [self-hosting guide](/docs/run-a-server/self-hosting/).

## What to know first

- Tokens belong to the server. A painter can pass theirs on and banning them doesn't revoke it, so give each member their own token and delete it when they leave.
- Every member needs Caelestis installed to see the shared templates and drafts. On iPhone and iPad it runs as a userscript through the Userscripts app.

Here's [how Caelestis compares with other Wplace overlays](/compare/).

## Start

1. Install Caelestis from the [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/), or get [the userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) for other browsers. The [install guide](/docs/start-here/install/) covers each one.
2. [Connect to a server](/docs/start-here/connect-to-a-server/) with your administrator token, or [set up your own](/self-host/).
3. Make a Report token for each member and send them the invite link for their token.
