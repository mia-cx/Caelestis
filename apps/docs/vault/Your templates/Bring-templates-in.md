---
title: Bring templates in
order: 1
---

<!-- story: As a painter, I want to bring in artwork from an image, a ZIP, Blue Marble, Wplace or the map itself, so that it appears in my library at the right place. -->
<!-- findings: F-TE5, F-TE6, F-TE7 -->

Import artwork, organise it into folders, or export a copy from the template panel. New to templates, or coming from Wplace's own overlays? Start with [Wplace templates, built in and with Caelestis](https://caelest.is/templates/).

## Import artwork

1. On **Local** or a folder, choose **New template**, then **Import template**. You can also choose **Import template** from the row's menu. **Import a template** below the list always imports into **Local**.
2. Choose a file. A Blue Marble JSON export, from any Blue Marble version, or a native `.wplace` file carries its world-map position. An image opens in the [template studio](Prepare-an-image), where you set its position and colours. A PNG saved by Blue Marble's **Download all templates** keeps its file name, such as `1231-47-183-593_My-Template.png`, and opens at that position, named after the rest of the file name.
3. To import into a server folder, connect with an administrator token and make sure the folder and the server are shown (their eye is on). Then choose **Import template** on that folder.

![The import control beside Local.](images/getting-started/import-template.png)

Templates can contain up to 64 megapixels. Caelestis loads artwork into memory as you view it. The tree keeps its progress and previews while other artwork is out of view.

### Import a ZIP

Choose **Import template** on the destination row and select a ZIP, such as a Ditherette batch. Each `.wplace` goes to its saved map position. A PNG with the same name beside it is skipped. A PNG on its own lands at the centre of your view. In a server, a template needs its position before it can upload: a PNG without one, or a backed-up template that was never placed, goes to **Local** instead, for you to place and copy to the server.

The archive’s directories become folders under the destination. Caelestis reuses matching folders and reports any skipped entries when the import finishes.

## Capture artwork from the world map

1. Right-click **Local** or a writable folder. Choose **Capture from canvas**.
2. Use the drawing tools to select the painted area. **Download PNG** saves the selection as an image.
3. To use the selection on the map, choose **Add as template** and confirm its placement.

![A rectangle selected over artwork in capture mode, with the drawing tools, Download PNG and Add as template.](images/templates/capture-from-canvas.png)

## Use Wplace templates and events

On the world map, Caelestis syncs local templates with Wplace's personal templates. It keeps Caelestis folders, appearance and source images alongside them. Wplace's alliance templates also appear in the library. Use [Alliance canvases](Paint-an-alliance-canvas) for artwork inside alliance editors.

During Seven Seals, the read-only **Events** folder lists open fragments with Wplace's progress. You can show or hide a fragment or use **Fly to**. Once Wplace draws a fragment near your view, you can also choose **Copy to Local** to keep your own copy.
