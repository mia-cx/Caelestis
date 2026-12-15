---
title: Templates
---

Import artwork, organise it into folders, or export a copy from the template panel. New to templates, or coming from Wplace's own overlays? Start with [Wplace templates, built in and with Caelestis](https://caelest.is/templates/).

## Import artwork

1. On **Local** or a folder, choose **New template**, then **Import template**. You can also choose **Import template** from the row's menu. **Import a template** below the list always imports into **Local**.
2. Choose a file. A Blue Marble JSON export, from any Blue Marble version, or a native `.wplace` file carries its world-map position. An image opens in the [template studio](Template-studio), where you set its position and colours. A PNG saved by Blue Marble's **Download all templates** keeps its file name, such as `1231-47-183-593_My-Template.png`, and opens at that position, named after the rest of the file name.
3. To import into a server folder, connect with an administrator token and make sure the folder and the server are shown (their eye is on). Then choose **Import template** on that folder.

![The import control beside Local.](images/getting-started/import-template.png)

Templates can contain up to 64 megapixels. Caelestis loads artwork into memory as you view it. The tree keeps its progress and previews while other artwork is out of view.

### Import a ZIP

Choose **Import template** on the destination row and select a ZIP, such as a Ditherette batch. Each `.wplace` goes to its saved map position. A PNG with the same name beside it is skipped. A PNG on its own lands at the centre of your view. In a server, a template needs its position before it can upload: a PNG without one, or a backed-up template that was never placed, goes to **Local** instead, for you to place and copy to the server.

The archive’s directories become folders under the destination. Caelestis reuses matching folders and reports any skipped entries when the import finishes.

## Back up your library

Right-click **Local** or a server and choose **Back up**. Caelestis downloads one ZIP with every folder and template on the current canvas, including empty folders, positions and pixels, and templates you have not placed yet. A Local backup also keeps each template's visibility and appearance. A server backup keeps which templates are published, and restoring it to a server publishes them again. If a template cannot be backed up, such as a server template whose artwork has not loaded, Caelestis names it and downloads nothing.

To restore it in another browser, or to send it to another painter, right-click **Local** or a server you administer and choose **Restore backup**. Restored templates arrive as new templates beside anything already there, so nothing you have is replaced. Folders with the same name in the same place are reused.

## Capture artwork from the world map

1. Right-click **Local** or a writable folder. Choose **Capture from canvas**.
2. Use the drawing tools to select the painted area. **Download PNG** saves the selection as an image.
3. To use the selection on the map, choose **Add as template** and confirm its placement.

![A rectangle selected over artwork in capture mode, with the drawing tools, Download PNG and Add as template.](images/templates/capture-from-canvas.png)

To save an image without adding a template, choose **Snapshot from canvas** instead. Select the area, then choose **Export to PNG**.

## Organise your library

Hover a row for its controls. Right-click to open its menu, or hold the row on a touchscreen. Arrow keys and Enter also work in the menu.

![A template row with its actions visible.](images/templates/row-actions.png)

- Choose **New folder** to group artwork. Drag a row to move it. Use **Manage tags** to create reusable tags and **Edit tags** to apply them to folders or templates.
- Search by name. Use the filters for sources, visibility, states, alarms, claims and tags. Sort by **Progress** or **Most mismatched** to find unfinished artwork.
- The eye shows or hides a row. To focus on one folder or template, right-click it and choose **Show only this**. Its row becomes visible and the other rows in the same folder are hidden. Show hidden artwork before changing its position or pixels.
- **Pop out menu** gives the library more room. Choose **Preview grid view** to expand folder cards and open a template's progress alongside its preview.

![The template filters.](images/templates/filters.png)

![Sort options beside the template search field.](images/templates/sort-and-filter.png)

## Move, replace or export artwork

| Action | When to use it |
| --- | --- |
| **Fly to** | Centre the view on the template. |
| **Move** | Drag a local template to another position. Confirm the placement. |
| **Copy to a server** | Upload a local template to a server you administer. Members see it only after you **Publish** it. |
| **Export .png** | Download the template pixels as an image. |
| **Export .wplace** | Keep the world placement with the artwork. Caelestis also includes the source and processing settings when available. |
| **Use canvas artwork** | Make the committed canvas pixels the target for the whole template. |
| **Update an area** | Select part of a world template to update from committed paint. |

![A template's menu with Export .wplace and Export .png.](images/templates/export-menu.png)

![Confirm and cancel buttons beside artwork during a move.](images/getting-started/placement-controls.png)

## Manage shared artwork

A template you upload or copy to a server stays unpublished, so only administrators see it. To share it with your group, open its menu and choose **Publish**, or use **Publish folder** on a folder to publish everything in it. **Unpublish** and **Unpublish folder** hide it again. Readers see folders containing published artwork. Only administrators can access unpublished artwork and its source. **Move to folder** changes where a server template lives. **Replace artwork** takes artwork from a local template. **Replace from image** opens the studio for a replacement version.

Use [Progress and collaboration](Progress-and-collaboration) to mark work finished, freeze its timelapse or import older history.

## Use Wplace templates and events

On the world map, Caelestis syncs local templates with Wplace's personal templates. It keeps Caelestis folders, appearance and source images alongside them. Wplace's alliance templates also appear in the library. Use [Alliance canvases](Alliance-canvases) for artwork inside alliance editors.

During Seven Seals, the read-only **Events** folder lists open fragments with Wplace's progress. You can show or hide a fragment or use **Fly to**. Once Wplace draws a fragment near your view, you can also choose **Copy to Local** to keep your own copy.
