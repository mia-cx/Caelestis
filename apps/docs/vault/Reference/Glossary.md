---
title: Glossary
order: 2
---

The words these guides use, in alphabetical order. Each term links to the guide that uses it most.

## Access token

A password-like code that a server owner gives you so Caelestis can connect to their server. Its scope decides what you can do: **Read** to view, **Report** to paint with the group, **Admin** to manage the server. See [Invite painters](Invite-painters).

## Alliance canvas

Your Wplace alliance's HQ, avatar or banner. Each opens in its own editor, apart from the world map, and Caelestis can place templates there too. See [Paint an alliance canvas](Paint-an-alliance-canvas).

## Backfill

Importing a server template's older history from [Wplace Museum](#wplace-museum), so its graph and timelapse start before your group's server first saw it. See [Manage a template's history](Manage-a-templates-history#backfill-a-template-or-folder).

## Blue Marble

Another Wplace template tool. Caelestis imports its exports with their map positions. See [Bring templates in](Bring-templates-in).

## Canvas

The surface you paint on. In these guides it usually means Wplace's world map, the one map everyone shares. An [alliance canvas](#alliance-canvas) is separate.

## Charges

Wplace's paint budget. Each pixel you submit spends one charge, and charges refill one at a time up to your maximum. See [Charge and level reminders](Charge-and-level-reminders).

## Claim

An area you mark as yours to paint, which other painters on your server see on the map. A **quick claim** is a rectangle you Ctrl-drag while Wplace's paint drawer is open, and it disappears when the drawer closes. A **region claim** is a shape you draw in the claim editor and save. It expires after 30 days without renewal from your own connection. See [See other painters and claim areas](See-other-painters-and-claim-areas).

## Coverage gap

Part of a template that the server hasn't [observed](#observed) yet, so the server doesn't know its state. A gap doesn't mean that part is finished. See [Follow progress](Follow-progress).

## Dashboard

A website that shows a server's published templates, progress and timelapses, without Wplace. See [Dashboard](Dashboard).

## Dock

A place where Caelestis and Wplace controls can sit: the edges of the map, the [panel rail](#rail) and several spots in Wplace's [profile menu](#profile-menu). You move controls between docks in [Edit layout](#edit-layout).

## Draft

Pixels you've placed in Wplace's paint mode but not submitted yet. A draft costs nothing until you press Wplace's **Paint** button. Then each pixel spends a [charge](#charges) and lands on the map for everyone.

## Edit layout

The Caelestis tool for moving, grouping, resizing and hiding the controls on the map. Hidden controls go to its **Hidden** tray. See [Arrange your controls](Arrange-your-controls#edit-layout).

## Favourite

A template you've saved to your work list, so you can find it again under **Favourites**. See [See other painters and claim areas](See-other-painters-and-claim-areas#favourite-a-template).

## Finish calendar

A month calendar of the day each server template should finish, at its current [pace](#pace). See [Follow progress](Follow-progress#see-when-templates-finish).

## Finished and frozen

Marks an administrator puts on a server template. **Finished** says the work is done and freezes its timelapse. **Frozen** stops the timelapse only. See [Manage a template's history](Manage-a-templates-history).

## Group

A set of controls behind one button on the map. For example, **Markers** opens four controls on the left edge of the map. See [Group controls behind one button](Arrange-your-controls#group-controls-behind-one-button).

## Invite link

A Wplace link that carries a server's address and an access token. Opening it in the browser where Caelestis is installed connects you to that server. Treat it like a password. See [Join your group's server](Join-your-groups-server).

## Local

The group of templates in the Caelestis panel that live only in this browser. Nobody else sees them, and you need no server for them. See [Organise your library](Organise-your-library).

## Markers

Small shapes Caelestis draws on single pixels so you can see work at a glance:

- **Template markers** show the template's colour on each of its pixels. They're always on.
- **Mismatch markers** sit on pixels painted the wrong colour.
- **Target markers** sit on unfinished pixels that need the colour selected in Wplace's paint drawer.
- **Overflow markers** sit on drafted pixels that a template doesn't need, because they fall outside it or the pixel is already correct.

**Show only the selected colour** (`S`) is not a marker. It hides every colour in the overlay except the one selected in Wplace's paint drawer. See [Make the overlay readable](Make-the-overlay-readable).

## Observed

Seen on the map by a server. A server observes a tile when a painter's browser sends it, and when the server downloads its templates' tiles from Wplace: every 6 hours, and when a template is published or changes. The server keeps counts and a record of which pixels match, are blank or have the wrong colour. It discards the image. A change on the map appears in the server's progress only after one of those. See [Follow progress](Follow-progress).

## Overlay

Your template, drawn over the Wplace map so you can see which colour belongs on each pixel. See [Make the overlay readable](Make-the-overlay-readable).

## Pace

How fast a template gains correct pixels, averaged over the period you choose in **Pace window**. Caelestis uses it to estimate when the template finishes. See [Follow progress](Follow-progress).

## Panel

The Caelestis window that lists your templates and holds **Appearance** and **Settings**. Click the Caelestis moon on the map, or press `C`, to open it.

## Pawtect

Wplace's anticheat. Wplace sends its flags with every paint. The switches in the [Danger zone](Settings-and-shortcuts#danger-zone) trip some of them, so they start off.

## Presence

Sharing where you are on the map with the other painters on your server: your [viewport](#viewport), your drafts and your claims. A server with painter presence supports nearby painters and claims. See [Control what you share](Control-what-you-share).

## Profile menu

The menu Wplace opens from your avatar. Caelestis can put controls such as the level calculator in it, between its rows or at its foot. See [Arrange your controls](Arrange-your-controls).

## Publish

Making a server template visible to everyone on the server. A template you upload stays unpublished, and only administrators see it, until you publish it. The exception is a backup ZIP: templates that were published when it was made are published again as soon as they import. See [Share and publish artwork](Share-and-publish-artwork).

## Rail

The strip of buttons down the edge of the Caelestis [panel](#panel). **Appearance**, **Settings** and **Edit layout** sit at its foot, and you can dock other controls on it. See [Arrange your controls](Arrange-your-controls).

## Season

The number of the Wplace canvas a server tracks. When Wplace starts a new canvas, it is a new season. Painters and claims meet only on servers for the same season.

## Server

A Caelestis server that a group runs to share templates, progress and painters' positions. You don't need one to paint alone. See [Join your group's server](Join-your-groups-server) or [Run a server](Choose-a-deployment).

## Template

An image with a position on the map. Caelestis draws it over Wplace and tracks which of its pixels are painted correctly. See [Your first template](Your-first-template).

## Template studio

The Caelestis editor that turns an image into a template: crop, resize, limit it to Wplace's colours and place it. See [Prepare an image](Prepare-an-image).

## Tile

A 1,000 × 1,000 pixel square of the Wplace map. Wplace downloads the map tile by tile, and servers measure progress per tile. **Tile borders** in [Settings → Painting](Settings-and-shortcuts#painting) shows where they end.

## Viewport

The part of the map on your screen. With **Share where I am** on, other painters on your server see it as a rectangle on their map.

## `.wplace` file

A Caelestis template file. It holds the image and its position on the map, so it opens in the right place. See [Bring templates in](Bring-templates-in).

## Widget

A Caelestis control that shows information instead of only a button, such as the charge countdown or the level calculator. You arrange widgets in [Edit layout](#edit-layout) like any other control.

## Wplace Museum

A public archive of the Wplace map at [wplace.museum](https://wplace.museum), made by the same people as Caelestis. A server for [season](#season) 0 can [backfill](#backfill) template history from it. For backfill, the daily snapshots up to 10 December 2026 come from [Wplace Daily Archives](https://wplace.eralyon.net) by Hugi-R. See [World timelapse](World-timelapse).
