---
title: Bring templates in
order: 1
---

Bring artwork into your template library from a file, a ZIP, [Blue Marble](Glossary#blue-marble) or the map itself, so it lands at the right place on the map. To start from a plain image, see [Your first template](Your-first-template).

Templates you keep in **Local** on the world map also appear in Wplace's own template list, and templates you make in Wplace appear in **Local**. Caelestis keeps its folders, appearance and source images alongside them. New to templates? Start with [Wplace templates, built in and with Caelestis](https://caelest.is/templates/).

## Import a file

1. Choose where the template goes:
   - Into **Local** or one of its folders: on that row, click **New template** and choose **Import template**. **Import a template** at the bottom of **Local** always imports into **Local** itself.
   - Into a server folder: you need an administrator token for the server, and the folder and the server must be shown, with their eye on. Then choose **Import template** on that folder.
2. Pick the file. What happens depends on the file:

   | File | What happens |
   | --- | --- |
   | `.wplace` file | Opens at its saved map position. |
   | Blue Marble JSON export, from any Blue Marble version | Each template opens at its saved position. |
   | PNG saved by Blue Marble's **Download all templates**, named like `1231-47-183-593_My-Template.png` | Opens in the [template studio](Prepare-an-image), already placed at the position in its name and named after the rest of the name. Check it and choose **Save**. |
   | Any other image | Opens in the [template studio](Prepare-an-image), where you place it and choose its colours. |
   | ZIP | See [Import a ZIP](#import-a-zip). |

3. Caelestis flies the map to a template that carries its position. The template appears in the folder you chose.

On a touch screen, row buttons stay hidden. Press and hold the row instead, then choose **Import template** in its menu.

![A folder's New template menu open with Import template outlined.](images/templates/folder-new-template.png)

A template can hold up to 64 megapixels, for example 8,000 × 8,000 pixels.

A template you import into a server stays unpublished, so only administrators see it until you [publish it](Share-and-publish-artwork#share-a-template-with-your-group). A server [backup](Export-back-up-or-move#back-up-your-library) is the exception, as [Import a ZIP](#import-a-zip) explains.

## Import a ZIP

A ZIP holds many templates at once, such as a Ditherette batch, a folder export or a backup from Caelestis.

A server backup made with **Back up** remembers which templates were published. Import it into a server, and those templates are published again straight away, so every member sees them. To review a backup first, restore it into **Local**, then copy the templates you want to the server one by one.

1. Choose **Import template** on the destination row and pick the ZIP.
2. Look for the templates under the destination. A message counts what was imported only when **Action feedback** is on in **Settings → Notifications**. Warnings and errors, such as a list of skipped files, always show.

What lands where:

- Each `.wplace` file goes to its saved map position. A PNG with the same name beside it is skipped.
- A PNG on its own lands hidden, at the centre of your view.
- The ZIP's directories become folders under the destination. Folders that already exist there with the same name are reused.

In a server, a template needs a map position before it can upload. A PNG on its own, or a template that was never placed, goes to **Local** instead, in folders named like the ZIP's.

To place a PNG that arrived without a position:

1. Find it under **Local** and turn on its eye.
2. Open its menu and choose **Move**.
3. Drag it into place and confirm the placement.
4. To put it on a server, [copy it there](Share-and-publish-artwork#share-a-template-with-your-group).

## Capture artwork from the world map

Turn art already painted on the map into a template, for example to repair it after griefing.

1. On **Local** or a writable folder, click **New template** and choose **Capture from canvas**. On a touch screen, press and hold the row and choose **Capture from canvas** in its menu. Capture works on the world map, not on alliance canvases.
2. Select the painted area with the drawing tools at the side of the map.
3. Choose **Add as template**. The new template starts over the art you selected. Drag it where you want it and confirm the placement.

![A rectangle selected over artwork in capture mode, with the drawing tools, Download PNG and Add as template.](images/templates/capture-from-canvas.png)

To save the selection as an image file, choose **Download PNG** instead. To save an image without making a template, use [Snapshot from canvas](Export-back-up-or-move#save-part-of-the-map-as-an-image).

## Wplace alliance templates and events

Your alliance's Wplace templates appear read-only in a **Wplace** folder. Use **Copy to Local** on one to keep your own copy. To paint inside an alliance editor, see [Paint an alliance canvas](Paint-an-alliance-canvas).

During a Wplace event with map fragments, such as Seven Seals, a read-only **Events** folder lists the open fragments with Wplace's progress. Show or hide a fragment, or use **Fly to**. Once Wplace draws a fragment near your view, **Copy to Local** appears on it too.
