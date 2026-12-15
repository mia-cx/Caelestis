---
title: Manage a template's history
order: 3
---

<!-- story: As a group lead, I want to set a template's dates, mark it finished or frozen, import older history and handle its alerts, so that its progress and timelapse tell the true story. -->
<!-- findings: F-PC7, F-PC8, N45, N47, A33, A34 -->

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
