---
title: Export, back up or move
order: 3
---

Keep a copy of your templates, send them to someone, or carry your whole library to another browser.

| You want to | Use |
| --- | --- |
| Send one template, or a folder of them, as files | [Export artwork](#export-artwork) |
| Keep your whole library, or move it to another browser | [Back up your library](#back-up-your-library) |
| Save a picture of part of the map | [Snapshot from canvas](#save-part-of-the-map-as-an-image) |

## Export artwork

Open the menu on a template, a folder, **Local** or a server, and choose a format:

| Action | What you get |
| --- | --- |
| **Export .wplace** | A `.wplace` file that keeps the template's map position, so it opens in the right place. Caelestis also includes the source image and studio settings when it has them. |
| **Export .png** | The template's pixels as an image, without a position. |

On a template you get one file. On a folder, **Local** or a server you get one ZIP, with a file for each template and a directory for each subfolder. Caelestis leaves out templates that were never placed on the map, and names them when the export finishes.

![A folder's menu open with Export .wplace and Export .png outlined.](images/templates/export-menu.png)

To open the files elsewhere, [import them](Bring-templates-in) there.

## Back up your library

A backup is one ZIP with every folder and template in **Local** or a server, including empty folders, positions, pixels and templates you haven't placed yet. A **Local** backup also keeps whether each template is shown and how it looks. A server backup keeps which templates are published. A backup doesn't keep tags, or the order you dragged rows into for **Custom order**.

1. Open the menu on **Local** or a server, and choose **Back up**.
2. Caelestis downloads the ZIP. The download is your confirmation. With **Action feedback** on in **Settings → Notifications**, a message also says how many templates it holds.

A backup covers the canvas the panel shows: the world map, or the alliance canvas you have open. It holds up to 1,999 folders and templates, 64 megapixels of templates in all, and 256 MB. If a library is larger, or a template can't be backed up, such as a server template whose artwork hasn't loaded, Caelestis names the problem and downloads nothing. Export folders one at a time instead.

An image you are still placing for the first time is left out. Finish placing it before you back up.

![Local's menu open with Back up and Restore backup outlined.](images/templates/local-menu-backup.png)

## Restore a backup or move to another browser

1. In the browser you're leaving, [back up](#back-up-your-library) **Local**.
2. In the other browser, [install Caelestis](Install) and open Wplace.
3. Open the menu on **Local** and choose **Restore backup**. Pick the ZIP.

Restored templates arrive as new templates beside anything already there, so nothing you have is replaced. Folders with the same name in the same place are reused.

You can also restore into a server you administer, or send the backup to another painter to restore. In a server, templates without a map position go to **Local**, for you to place and copy to the server. Templates that were published when you backed them up are published again straight away, and **Import template** on a server does the same with a backup ZIP. To review a backup before members see it, restore it into **Local** and copy templates to the server one by one.

A backup holds templates, not server connections or settings. In the other browser, [join your servers](Join-your-groups-server) again. To move settings between the userscript and the extension in one browser, see [Move from the userscript to the extension](Install#move-from-the-userscript-to-the-extension).

## Save part of the map as an image

To save a picture of painted art without adding a template:

1. Open the menu on **Local** or a folder and choose **Snapshot from canvas**. It works on the world map, not on alliance canvases.
2. Select the area with the drawing tools at the side of the map.
3. Choose **Export to PNG**.

<!-- capture: Snapshot from canvas on the world map, current pixel UI: a rectangle selected over painted art, the drawing tools at the side of the map, and Export to PNG in the selection toolbar outlined. Crop to the selection and toolbar. -->
