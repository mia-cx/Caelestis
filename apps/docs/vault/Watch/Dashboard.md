---
title: Dashboard
order: 1
aliases:
  - use-caelestis/dashboard
---

Follow your group's artwork in a browser, without opening Wplace: its progress, its [pace](Glossary#pace), who painted it and a timelapse of the map. Open your group's dashboard, or [the official dashboard](https://caelest.is/frontend/) and [connect it](#connect-the-dashboard) to your server. To watch any part of the Wplace map rather than your group's templates, use the [world timelapse](World-timelapse).

## Find the artwork

The home page lists your server's folders, each with its progress bar, and **Ungrouped templates** for templates outside any folder.

1. Click the arrow beside a folder to show what's in it.
2. Click a folder's name to open its page. It adds up the published artwork in that folder and its subfolders.
3. Click a template to open its page, with its size, position, progress and history.
4. Click **View on wplace** on a template's page to open that spot on the map.

![The dashboard home page for Moonlit Pixels: the header with Join on Discord, Install Caelestis and the theme button, the home page copy, the Amsterdam folder expanded to its template card, and Ungrouped templates below.](images/dashboard/home.png)

![The Museum wall template at 75%, with View on wplace, the recorded map and the Template overlay slider.](images/dashboard/template.png)

To share a template or folder, copy the page's address. For a main-map template, Wplace Museum draws the preview. An active template's preview runs up to the most recent midnight UTC. A new template can show a still until there's enough history to play. Folder links use the server's preview image. A server you connected to yourself is remembered only in your browser, so someone else opening a link to the official dashboard won't see your server. Share your group's own dashboard address instead.

## Watch a timelapse

The timelapse plays [Wplace Museum](World-timelapse)'s recording of the map around the artwork, over the dates your group [set for progress](Manage-a-templates-history#set-progress-dates). A folder's replay continues until all its templates stop.

1. Open a template or folder. Drag the map to move it, and zoom with the buttons, or with the wheel while holding Ctrl or ⌘. On a touch screen, use two fingers. A folder opens where most of its artwork is.
2. Drag **Template overlay** to compare the target with what's on the map.
3. Press play below the map, or click the map. Choose a speed, or under **Whole history in** choose **10 s**, **30 s** or **1 min** to play everything in that time.
4. Drag the timeline to jump to a date. You can also click the **Progress & pace** graph, or drag the blue line on it, to move the map to that moment.
5. Drag the timeline to its end to see the newest recording. The museum runs up to an hour behind Wplace, so the time beside the timeline is when that picture was taken. A frozen template's timeline ends where it was frozen, while its graph carries on.

![The speed menu open above the timelapse controls, with speed presets and Whole history in 10 s, 30 s and 1 min.](images/dashboard/timelapse.png)

![The player paused on 23 December, with the blue line on Progress & pace at the same time.](images/dashboard/timelapse-playhead.png)

If a template moved nearby after a [backfill](Manage-a-templates-history#backfill-a-template-or-folder), the timelapse opens on both places.

The museum records Wplace's main map only, so a server for a Wplace event shows the graph without a timelapse. If the museum can't be reached, click **Try again**.

## Read progress and pace

**Progress & pace** shows how many pixels match the target and how many are the wrong colour. Beside its heading is the estimated time to finish.

| Control | What it does |
| --- | --- |
| **based on** | The history the finish estimate uses. The default is seven days. |
| **pace** | Pace lines averaged over windows from **30m** to **30d**. A short window shows bursts of work, and a long one smooths them out. The 30-minute line uses the last day's detailed history. |
| **who** | **All users** shows the net change in matching pixels for this template or folder. Pick painters to add a line for each: the pixels their browser reported, in their Wplace colour. |
| **range** | How much history to show. Drag the handles below the graph to narrow the dates, or double-click the time window to show everything. |

![Progress & pace over the whole history with the 1h and 6h pace lines, and the range handles below the graph.](images/dashboard/pace.png)

![The who selector open, listing All users and each painter with their reported pixels.](images/dashboard/pace-who.png)

Point at the graph for counts and rates in pixels per hour. Scroll inside a tall card to read all its rows.

![A hover card for an imported snapshot, with its date, source and correct and mismatched counts.](images/dashboard/hover-card.png)

How to read the lines:

- **All users** pace counts the change in matching pixels, so it includes people who don't use Caelestis.
- A change to the target artwork can move the progress line without anyone painting.
- A rolling rate can drop to zero between measurements.
- A gap means the server has no measurement for that time.
- Dashed parts come from [imported snapshots](Manage-a-templates-history#backfill-a-template-or-folder).

## See colours and contributions

**Leaderboard** ranks up to 100 painters by the pixels their browsers reported on the artwork. A painter can [earn credit after an artwork update](Share-and-publish-artwork#replace-the-artwork).

![The Leaderboard ranking five demonstration painters by pixels placed, with active days and last seen.](images/dashboard/leaderboard.png)

**Contributions** shows a calendar of daily activity. Use **who** to see one painter or **all users**. Point at a day for its numbers.

![Contributions with who set to all users, above a calendar of daily activity.](images/dashboard/contributions.png)

![Contributions filtered to one painter with the who selector.](images/dashboard/contributions-who.png)

**Progress by colour** shows how many pixels match in each colour. Use **Sort by** to find the biggest jobs left. On a folder page, it appears once every published template in the folder has been counted.

![Progress by colour, sorted by palette index, with a bar and count for each colour.](images/dashboard/colour-progress.png)

## Connect the dashboard

Your group's own dashboard usually connects to its server by itself. Use the link at the bottom of the page to connect it yourself or to add a token:

- **connect to a server** opens **Connect to a template server**. Enter the **Server URL**, and an **Access token** if the server needs one, then click **Connect**.
- **server:** and a name shows which server you're connected to. Click it to switch servers or change your token.
- **access token** appears instead on a dashboard fixed to one server. Click it to enter your token.

![Connect to a template server, with an example Server URL, an empty Access token field and Connect.](images/dashboard/connect-server.png)

The server and token stay in this browser only. To stop using a token, for example after connecting with your **Admin** token, open the same dialog, empty **Access token** and click **Connect**.

With a token, your browser talks to the server directly. On a server deployed to Cloudflare, the dashboard and the server have different addresses, so enter the backend Worker's address as **Server URL**, not the dashboard's. To go back to the normal connection, open the dialog, enter the dashboard's own address as **Server URL**, empty **Access token** and click **Connect**.

With an **Admin** token, a **linked accounts** link appears at the bottom too. [Moderate painters](Moderate-painters#find-linked-accounts) explains it.

The button beside **Install Caelestis** at the top switches between light and dark. To paint the artwork you're watching, choose **Install Caelestis**.

If the dashboard can't reach the server, see [Troubleshooting](Troubleshooting#the-dashboard-says-it-cannot-reach-the-server).
