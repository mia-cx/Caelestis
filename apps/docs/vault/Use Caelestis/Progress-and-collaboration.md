---
title: Progress and collaboration
---

Check which pixels still need paint, find nearby painters and mark your work area. A connected server shares those observations with other painters.

## Read a template's progress

In the template panel, choose **Expand progress** on a template or folder row. The counts separate correct, mismatched and unpainted pixels. Choose **Show colour progress** for the per-colour breakdown. You can also inspect totals on a server row.

For published server templates, the graph shows correct and mismatched pixels over time. A folder combines its templates on one graph. Choose a **Pace window** to average the pace line over that period. When there is enough progress to estimate a finish, the estimate uses the same period.

![Expanded userscript progress with its counts and colour breakdown.](images/progress/template-progress.png)

Server progress measures observed canvas pixels. Paint reports identify contributors. A coverage gap means some of the canvas has not been observed yet.

The [dashboard](Dashboard) shows shared progress and history outside Wplace.

## Set progress dates

As a server administrator, right-click a world-map template or folder and choose **Progress dates**. In the dialog, click the start day and then the end day on the calendar. Progress counts through the whole end day in UTC. Clear either date to leave that end open, then choose **Save**. A template inherits its folder’s dates wherever its own dates are empty.

## Finished, frozen, and warnings

Server administrators can open a template's actions menu and choose **Mark as…**.

| Mark as | Meaning |
| --- | --- |
| Finished | Marks the template as finished and stops ordinary work reporting for it. |
| Frozen | Stops its timelapse at the moment you mark it, instead of continuing the recording. |

![The server template's Mark as menu with Finished and Frozen options.](images/templates/lifecycle.png)

Marking a template **Finished** also freezes its timelapse. To resume recording, clear **Finished**, then clear **Frozen**. Clearing **Finished** alone does not restart the timelapse.

**Progress dates** is separate: it changes the period progress counts over, and keeps the history.

The server also raises warnings on its own. A regression or grief warning reports a loss of correct pixels, and a sustained-grief alert tracks continuing damage. An administrator can use **Dismiss grief alert** when an alert has been dealt with.

## Backfill a template or folder

Import older world-map history from the Eralyon archive on a season 0 server you administer.

1. Right-click a server template or folder and choose **Backfill history**. For a folder job, both your client and server must support folder backfill. It includes templates in subfolders. With a template-only version, run the action on each template.
2. Under **Backfill from**, choose a dotted day on the calendar. Each dot marks a UTC day with an Eralyon snapshot. The import starts with that day’s first snapshot. Check the snapshot and tile counts and any gaps in coverage.

3. Click **Backfill**. You can close the form or tab and reopen it to check progress. **Cancel** stops remaining work and keeps imported observations. Use **Retry backfill** after a cancellation or failure.

   ![A running backfill at 174 of 421 tile observations, with imported, skipped and failed counts and Cancel.](images/progress/backfill-running.png)

The server compares snapshots with the current artwork at its current position. Existing observations take precedence. Archive pace measures net progress between snapshots. The archive cannot identify who painted those pixels.

## Favourites

Use **Favourite** in a template's actions menu to save it in your work list. Use **Unfavourite** to remove it.

Open **Favourites** to return to saved work. Administrators can select **Show everyone's favourites** on the servers they manage.

## Nearby painters

Turn on **Share where I am** in **Settings → Privacy and sharing** to share your viewport and draft pixels while the tab is open. Turn on **Show other painters** in **Settings → Other painters** to see other people's shared activity.

The Painters drawer lists people near your viewport. Its online total can include people elsewhere on the server. Use the flight button beside a painter's name to visit their shared viewport. In the claims list, **Clear claim** removes one of your saved regions.

### Ban a painter

Connected with an administrator token, you see a ban button beside each painter in the Painters drawer. Banning blocks the painter's Wplace account and the browser it connected from, so their other accounts in that browser are blocked too. While they're banned, they see no one's viewport, draft or capture lobby where the ban holds. Their open connections there end at once. A ban never revokes a token, since painters share them.

There are two kinds of ban:

- **Ban from event** keeps the painter off the event's canvas. It's offered only on an event server.
- **Ban from server** keeps the painter off every canvas of that server, in every season, and also closes the server's live template updates to their browser.

You can also right-click a painter's viewport on the map. The menu lists every painter whose viewport or draft is under the pointer; point at one for **Fly to** and the bans you can give them. A right-drag rotates the map as usual.

Banned painters are listed under **Banned** in the same drawer, each with the kind of ban. **Unban** lets them connect again. An administrator token always connects, so you can lift a ban even from a banned browser.

### Find linked accounts

As a server administrator, you can check whether one person paints on several Wplace accounts.

1. Connect the dashboard with an administrator token.
2. Choose **linked accounts** in the footer.
3. Review the groups under **Shared by several accounts**. **Same browser** is the strongest sign: both accounts reported one browser profile. **Same network** can also be a shared household, school or VPN. **Same machine info** only means the same browser version, platform and language, which many people share. Each browser reports its own Wplace ID, so treat a match as a lead and confirm it before you act on it.
4. Search **Accounts** by name or Wplace ID to see every device an account used.

Every server keeps these records, whenever a painter's browser opens a live connection to it. For each Wplace account, the server keeps its Wplace ID, its display name and, for each browser and network it connected from, the browser's hashed identifier, a keyed hash of its IP address, and the browser details it sends: `User-Agent`, `Accept-Language`, `Sec-CH-UA`, `Sec-CH-UA-Platform` and `Sec-CH-UA-Mobile`. It also keeps when each was first and last seen and how many times it connected. The IP address itself is never stored. Records are deleted 30 days after their last connection.

On Cloudflare the IP comes from Cloudflare's edge. On Node, set `CLIENT_IP_HEADER`, or `server.clientIpHeader` in [Helm](Kubernetes-with-Helm), to the header your reverse proxy sets, such as `x-forwarded-for`. Until then, every network shows as unknown.

[Privacy and sharing](Settings-and-shortcuts#privacy-and-sharing) and [Other painters](Settings-and-shortcuts#other-painters) let you control viewports and claims separately.

## Claim an area for this painting session

With presence sharing active, open Wplace's paint drawer. Hold Ctrl and drag a rectangle on the map. Ctrl-click your rectangle to remove it. Closing the paint drawer or the tab clears your temporary claims.

## Draw a region claim

Sign in to Wplace and connect with a report or administrator token. The server must support painter presence. Choose **Claim a region** in the Painters drawer, or press its shortcut, `M` by default.

Choose a drawing tool, then draw the area you intend to paint. The editor has shape, pen, pencil, brush, selection, lasso, eraser, and hand tools. Hold or right-click a grouped tool to open its alternatives.

![The claim editor before drawing, with its tools on the left and Save claims at the top.](images/collaboration/claim-editor.png)

Click **Save claims** to save the current regions. **Cancel** discards the edits.

Use the selection tool to move, resize or rotate a shape. Use direct selection to edit its anchors. Saved claims can cross template boundaries. They expire after 30 days without renewal from an authenticated owner connection.
