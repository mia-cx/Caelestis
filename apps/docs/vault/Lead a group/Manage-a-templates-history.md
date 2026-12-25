---
title: Manage a template's history
order: 3
---

Set the dates a template's progress counts over, mark it finished, import its older history, and deal with damage warnings, so its progress graph and timelapse tell the true story. Every action here needs an **Admin** token and works on templates under your server in the Caelestis panel.

## Set progress dates

Progress dates set the period a template's progress counts over. The history outside it stays on the server.

1. Right-click a world-map template or folder under your server and choose **Progress dates**.
2. On the calendar, click the start day, then the end day. Progress counts through the whole end day, in UTC.
3. To leave one end open, clear that date with the × beside it.
4. Choose **Save**.

A template without dates of its own uses its folder's dates.

![The Progress dates dialog for Starry Night, with 2 Dec 2026 to 14 Dec 2026 picked on its calendar, a × beside each date, and Save.](images/templates/progress-dates.png)

## Finished, frozen, and warnings

Right-click a template under your server and choose **Mark as…**, then one of these:

| Mark as | What happens |
| --- | --- |
| **Finished** | The server stops recording paint and map changes for it, and it shows on the [Finish calendar](Follow-progress#see-when-templates-finish) on that day. Its timelapse freezes too. |
| **Frozen** | Its timelapse stops at the moment you mark it. Everything else carries on. |

![A server template's menu as an administrator, with Mark as… open on Finished and Frozen.](images/templates/lifecycle.png)

To start recording again after **Finished**, clear **Finished**, then clear **Frozen**. Clearing **Finished** alone leaves the timelapse frozen.

### Warnings

The server watches every template and raises a warning on its own when one loses correct pixels:

- **Regression:** the template lost correct pixels. Its row turns orange.
- **Sustained griefing:** the damage goes on. Its row turns red.

A row with a warning shows ⚠️. Point at it to see how many pixels were lost. The Caelestis button on the map shows how many warnings are new, and the count clears once you see those rows in the panel.

![The panel with Amsterdam flag's row orange and marked ⚠️ for a regression, and its folder and server marked too.](images/templates/alarm-rows.png) ![The Caelestis moon on the map with a badge counting one new warning.](images/templates/alarm-badge.png)

To get a message on Wplace when a warning appears, open **Settings → Notifications** and switch on **Template regressions** or **Sustained griefing**. Both are off by default. You only get messages for templates you have visible, and none while Wplace's paint drawer is open or the tab is in the background.

Once you've dealt with griefing, right-click the template and choose **Dismiss grief alert**. That clears it for everyone. Any later loss raises a new warning.

## Backfill a template or folder

Import a template's history from before your server started watching it. The history comes from [Wplace Museum](Glossary#wplace-museum), with about one snapshot of the Wplace map a day since 9 August 2025, and one an hour since the evening of 10 December 2026. The daily snapshots come from [Wplace Daily Archives](https://wplace.eralyon.net) by Hugi-R, and the hourly ones from the museum's own recording. It works only on a server set to Wplace [season](Glossary#season) 0, the season the museum covers.

1. Right-click a template or folder under your server and choose **Backfill history**. A folder includes the templates in its subfolders.
2. Under **Backfill from**, pick a day with a dot on the calendar. Each dot is a UTC day with a snapshot. The import starts from that day's first snapshot.
3. Check the snapshot and tile counts, and any gaps in coverage.
4. Click **Backfill**.

![The Backfill dialog for Pearl Earring before starting: dotted days with a snapshot, 9 August selected, 458 snapshots at 1 tile each, and 9 gaps longer than 36 hours.](images/progress/backfill-template.png) ![The same dialog backfilling Starry Night, 100 of 458 tile observations processed, with Cancel.](images/progress/backfill-running.png)

The server counts the template's pixels in each snapshot and keeps the counts, not the map images. A template on one tile takes a few seconds, and one on 24 tiles a few minutes. Very large imports are refused with the advice to pick a later day.

The import keeps running if you close the dialog or the tab. Open **Backfill history** again to check on it. **Cancel** stops the remaining work and keeps what's already imported. If the museum doesn't answer for a tile, the server tries it again a few times over about 12 minutes while the rest carries on. Use **Retry backfill** after a cancellation or a failure. It downloads only what's missing.

The server compares each snapshot with the template's current artwork at its current position, and it never overwrites its own observations. Imported history shows the net change between snapshots, so it can't tell who painted.
