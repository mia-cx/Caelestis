---
title: Make the overlay readable
order: 2
aliases:
  - use-caelestis/overlay-and-painting
---

<!-- story: As a painter, I want to adjust markers, colours and the art around my template, so that I can see clearly what to paint. -->
<!-- findings: F-OP1, F-OP2, F-OP3, F-OP4, N36, N38, N39, A26, A29 -->

Change the overlay to see where each colour belongs. These controls adjust the view and preserve the stored artwork.

## Set up markers

Open **Appearance** at the foot of the Caelestis panel rail. Expand the group for the pixels you want to see.

| Group | What it marks |
| --- | --- |
| **Template markers** | Each pixel in a visible template, in its template colour. Use **Presets** to try full, corner or small pixels. |
| **Mismatch markers** | Painted pixels that differ from the template. To mark blanks too, turn on **Include unpainted pixels** under **Marking**. **Only under** sets the maximum percentage of unpainted pixels for this to apply. |
| **Target markers** | Unfinished pixels that need the colour selected in Wplace’s paint drawer. |
| **Overflow markers** | While painting, drafts outside every visible template or on pixels that already match. Transparent parts of a template count as outside. |

Use the switches beside the mismatch, target and overflow groups to show those markers. In the [Default layout](Arrange-your-controls#edit-layout), you can also toggle them from the left edge of the map.

### Change a marker style

1. Under **Measured in**, choose **Art pixels** to make the marker grow as you zoom in. Choose **Screen pixels** to keep it the same size on screen. Compare **Zoomed out** and **Zoomed in** in the preview.
2. Choose a **Shape** and expand its settings. Set the sides of a **Polygon**, the points of a **Star** or the arms of a **Cross**. Adjust the size and round the corners. For a **Sprite**, choose a PNG or SVG under **Image**. Caelestis tints it with the marker colour.
3. Open **Fill and outline** to adjust opacity or turn on **Contrast outline**. Choose the outline’s own unit under **Outline measured in**, then set its thickness.
4. Open **Position** to rotate the marker or offset it from the centre of its pixel. Reset a row to restore its default. Reset the group to restore the whole marker style, including its on/off switch where available.

![Corner markers leave the centre of each pixel visible.](images/overlay/corner-pixel-outline.png)

## Change one template

Open the template’s display menu with the **⋮** button just outside its top-right corner on the map, or press `T`. Expand the marker group or **Colours**.

**Use defaults** keeps a group linked to the default appearance. Turn it off to give this template its own settings.

## Show only the colours you need

In **Colours**, toggle palette swatches to show or hide those colours in the overlay. **Highlight the selected colour** follows your selection in Wplace's paint drawer. Under **Mismatch markers → Marking**, use **Dim other colours** to make other mismatch markers less prominent.

![Colour visibility controls beside the resulting overlay.](images/overlay/colour-visibility.png)

## Hide surrounding art

On the panel rail, choose **Hide art outside templates**. Painted art stays visible wherever a visible template asks for a pixel, so you can still see your progress. Art around the template and in its transparent gaps disappears. Choose **Show art outside templates** to bring it back.

## Measure a distance

Choose **Measure a distance** on the right edge of the map in the Default layout. Drag from the first pixel to the last. The label shows pixels across and down, then the straight-line distance in pixels and tiles. Click or tap without dragging to clear the line. Press Escape or choose **Stop measuring (Esc)** to leave the tool.

To see where each 1,000 × 1,000 pixel tile ends, turn on **Tile borders** on the panel rail or in **Settings → Painting**.
