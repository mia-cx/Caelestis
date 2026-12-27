---
title: Follow progress
order: 1
aliases:
  - use-caelestis/progress-and-collaboration
---

See how much of a shared template is done, how fast it's moving and when it should finish, so you know where your help counts. Everything here works in the Caelestis panel on Wplace. To follow progress without opening Wplace, use the [dashboard](Dashboard).

## Read a template's progress

1. Open the Caelestis panel and find the template or folder.
2. Choose **Expand progress** on its row. In grid view, choose **View progress** on its card instead.
3. Read the three counts: pixels painted the right colour, pixels painted the wrong colour (mismatched), and pixels nobody has painted yet.
4. Choose **Show colour progress** to see each colour's correct pixels out of its total. In a narrow panel each colour shows a percentage instead. To count what's left in each colour, see [Find what's left to paint](Find-whats-left-to-paint).

![Museum wall at 75% with the three pixel counts, an estimated three days left and the graph set to 7d pace.](images/progress/template-progress.png)

Where the numbers come from depends on the template:

- **A server template on the world map:** the server counts it from the map [tiles](Glossary#tile) it has [observed](Glossary#observed). Members' browsers send tiles as they browse and paint, and the server also downloads the template's tiles from Wplace itself, when the template is published or its artwork changes and every 6 hours after that. Between those, the server's count can lag behind the map. A part nobody has observed yet is a [coverage gap](Glossary#coverage-gap): the server doesn't know its state, so it doesn't count it as finished, and the progress graph breaks its line there.
- **A Local template:** your own browser counts what it draws.
- **A template on an alliance canvas:** your browser counts the copy drawn in the editor.

The graph in the panel shows counts. To see the map at a point on the graph, [open the template on the dashboard](Dashboard#watch-a-timelapse).

## Watch the pace and the finish estimate

A published server template's expanded row also shows a graph of correct and mismatched pixels over time. A folder's row adds up its published templates on one graph.

1. Expand the row, as above.
2. Choose a **Pace window**, from 30 minutes to 30 days. The [pace](Glossary#pace) line averages over that period. A short window shows bursts of work, and a long one smooths them out.
3. Read the estimate above the graph. When the template is moving forward, Caelestis estimates when it finishes from the pace over the same window.

## See when templates finish

The **Finish calendar** button appears when you [add your first server](Join-your-groups-server). The calendar shows a month of finish dates for the published world-map templates on the servers you're connected to.

1. Click **Finish calendar** on the right edge of the map. If you moved it, see [Arrange your controls](Arrange-your-controls).
2. Look for dots under the days. A filled dot is an estimated finish. A hollow dot is a template a lead marked [finished](Glossary#finished-and-frozen).
3. Click a day to list what finishes on it, with the time. Use **Previous month**, **Next month** and **Today** to move around, or the arrow keys.
4. Click a template in the list to fly to it on the map.

![The Finish calendar open beside its button, with 16 December selected and its list naming Starry Night and Pearl Earring, both finished at 17:21.](images/progress/finish-calendar.png)

The calendar uses the panel's **Pace window**, so both give the same date. A template has no entry when it's Local, unpublished, on an alliance canvas, finished without a recorded date, or not moving forward, or while its history is still loading.

## When templates overlap

Where two visible templates overlap, only the top one draws and counts. The lower template's pixels under it don't draw, don't show mismatch markers and don't count toward its progress in your browser. To check the lower template, hide the upper one, or choose **Show only this** on the lower one. [Organise your library](Organise-your-library#choose-which-template-is-on-top) explains which template sits on top.

A server template on the world map takes its progress from the server, so an overlap on your screen doesn't change its numbers.

## Spot damage

The server warns when a template loses correct pixels. Its row gets a ⚠️ and turns orange for a loss, or red while griefing continues. Point at the ⚠️ to see how many pixels it lost. [Manage a template's history](Manage-a-templates-history#warnings) explains the warnings and how to get a message when one appears.
