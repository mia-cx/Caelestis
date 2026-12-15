---
title: Overlay and painting
---

Change the overlay to see where each colour belongs. These controls adjust the view and preserve the stored artwork.

## Set up markers

Open **Appearance** at the foot of the Caelestis panel rail. Expand the group for the pixels you want to see.

| Group | What it marks |
| --- | --- |
| **Template markers** | Each pixel in a visible template, in its template colour. Use **Presets** to try full, corner or small pixels. |
| **Mismatch markers** | Painted pixels that differ from the template. To mark blanks too, turn on **Include unpainted pixels** under **Marking**. **Only under** sets the maximum percentage of unpainted pixels for this to apply. |
| **Target markers** | Unfinished pixels that need the colour selected in Wplace’s paint drawer. |
| **Overflow markers** | While painting, drafts outside every visible template or on pixels that already match. Transparent parts of a template count as outside. |

Use the switches beside the mismatch, target and overflow groups to show those markers. In the [Default layout](Wplace-panel#edit-layout), you can also toggle them from the left edge of the map.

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

## Find remaining work

1. Open Wplace's paint drawer and select a swatch. You can also use Wplace's picker, or middle-click, on a template pixel. Wplace picks the template colour and selects the swatch itself. On a pixel you drafted, Wplace picks your draft's colour, unless you middle-click with **Keep picking while dragging** on.
2. Check the remaining count in the palette. Middle-click a swatch to visit remaining pixels of that colour.
3. Hold Shift while painting to restrict the brush to unfinished pixels that need that colour. With Shift+Space, the brush waits where it would cross a skipped pixel, unless [**Paint past skipped pixels**](Settings-and-shortcuts#danger-zone) is on.

![Wplace's picker used on a template strawberry, with the template's orange selected in the palette.](images/painting/native-colour-pick.png)

After a flight or jump, Wplace paints where the mouse last moved until you move it again, unless [**Update cursor after flying**](Settings-and-shortcuts#danger-zone) is on.

The middle-click navigation order is in **Settings → Painting**. It searches the template under the viewport centre, or the nearest template if the centre is empty.

![The selected Wplace colour, remaining-work counts, and markers on the map.](images/painting/colour-work.png)

## Hide surrounding art

On the panel rail, choose **Hide art outside templates**. Painted art stays visible wherever a visible template asks for a pixel, so you can still see your progress. Art around the template and in its transparent gaps disappears. Choose **Show art outside templates** to bring it back.

## Measure a distance

Choose **Measure a distance** on the right edge of the map in the Default layout. Drag from the first pixel to the last. The label shows pixels across and down, then the straight-line distance in pixels and tiles. Click or tap without dragging to clear the line. Press Escape or choose **Stop measuring (Esc)** to leave the tool.

To see where each 1,000 × 1,000 pixel tile ends, turn on **Tile borders** on the panel rail or in **Settings → Painting**.

## Set a charges-full reminder

The charge countdown sits above Wplace’s paint button in the Default layout. While it shows a calendar icon, press the countdown and add the downloaded `.ics` event to your calendar. The event uses the full time predicted when you press it. On iPhone and iPad, the Caelestis app, in private beta for now, [can send a notification](iPhone-and-iPad#charges-full-notifications) that follows your charge balance.

## Keyboard controls

To look up or change a key for painting, peeking at the map or hiding an overlay, see [Keyboard](Settings-and-shortcuts#keyboard). The colour cycling keys and keyboard draft submission have separate switches in the [Danger zone](Settings-and-shortcuts#danger-zone).
