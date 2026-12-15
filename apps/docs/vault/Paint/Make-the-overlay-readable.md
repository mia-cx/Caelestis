---
title: Make the overlay readable
order: 2
aliases:
  - use-caelestis/overlay-and-painting
---

Change how your template draws on the map until you can tell at a glance which pixels need paint. Caelestis draws your template as small squares by default, and it can add [markers](Glossary#markers): small shapes on pixels that need attention. Nothing on this page changes the template itself, only how it looks on your screen.

## Set up markers

Open **Appearance** at the foot of the Caelestis panel's [rail](Glossary#rail), the strip of buttons along its edge. Each group below is one kind of marker. Expand a group to style it. Mismatch, target and overflow markers have a switch in their group's header to turn them on or off. Template markers are always on.

| Group | What you see by default | Marks | Starts |
| --- | --- | --- | --- |
| **Template markers** | A small square in the template's colour | Every pixel of a visible template | Always |
| **Mismatch markers** | A magenta + | Painted pixels that differ from the template | Off |
| **Target markers** | A cyan + | Unfinished pixels that need the colour selected in Wplace's paint drawer | Off |
| **Overflow markers** | A red × | [Drafts](Glossary#draft), pixels you placed but haven't sent yet, that land outside every visible template, or on a pixel that already matches. Transparent parts of a template count as outside. | On |

<!-- capture: One patch of map at pixel zoom with a template, annotated: a template marker, a magenta mismatch marker on a wrong pixel, a cyan target marker with a colour selected, and a red overflow × on a stray draft. Label each kind. Crop to about 40 × 25 pixels of map. -->

In the default layout, the buttons down the left edge of the map toggle the same markers: **Show only the selected colour**, then mismatch, target and overflow markers. `W` toggles mismatch markers and `X` toggles target markers.

Mismatch markers skip blank pixels unless you open **Marking** and turn on **Include unpainted pixels**. Blank pixels then get a marker once the template is nearly done: **Only under** sets how much of it may still be blank, 5% by default. That way they help you find the last few gaps instead of covering a new template.

### Change a marker style

The quickest change is a preset. Under **Template markers**, choose a **Presets** style: **Small pixel**, **Full pixel**, **Corner** or **Diamond**. Small pixel and Diamond leave most of each pixel open and add a contrast outline, so you see the painted colour around them. Full pixel covers the pixel at 60% opacity. Corner leaves the centre open.

To fine-tune a marker of any kind:

1. Under **Measured in**, choose **Art pixels** if the marker should grow as you zoom in. Choose **Screen pixels** to keep it the same size on screen. The **Zoomed out** and **Zoomed in** previews show the difference.
2. Choose a **Shape** and expand its settings. Set the sides of a **Polygon**, the points of a **Star** or the arms of a **Cross**. For a **Sprite**, choose a PNG or SVG under **Image**. Caelestis tints it with the marker colour.
3. Open **Fill and outline** to change the opacity or turn on **Contrast outline**.
4. Open **Position** to rotate the marker or move it off the centre of its pixel.

Each row has a reset button that restores its default. The reset in the group's header restores the whole group, including its on/off switch.

<!-- capture: The Appearance editor open in the panel, current pixel UI: the four marker groups (Template, Mismatch, Target, Overflow markers) with their header switches, Template markers expanded to show Presets with Diamond selected, Measured in, and the contrast outline control. Crop to the panel. -->

<!-- capture: The same template marker style, Measured in Art pixels, at two map zoom levels side by side, so the marker visibly grows. Crop each half to the same patch of about 12 × 8 pixels. -->

## Show only the colours you need

1. In **Appearance**, expand **Colours**.
2. Click a swatch to hide or show that colour in the overlay. **All**, **Free**, **Premium** and **Owned** set every swatch at once. **Owned** keeps the colours your Wplace account has.
3. To follow whatever colour you pick in Wplace's paint drawer, press the palette button beside the presets, the **Show only the selected colour** button on the map, or `S`. The overlay then shows only that colour.

While you follow the selected colour, mismatch markers for other colours turn yellow, so they read as "not this pass". Change that under **Mismatch markers → Marking**: **Dim other colours** turns it on or off, **Faded to** sets their strength, and **Marked in** sets their colour.

<!-- capture: The Colours group with a few swatches hidden, beside the overlay showing only the remaining colours. Crop to the panel group and the template patch. -->

## Change one template

The settings above are the defaults for every template. To give one template its own look:

1. Press the **⋮** button just outside the template's top-right corner on the map, or press `T` with the template in view. Its display menu opens.
2. Expand a marker group or **Colours**.
3. Turn off **Use defaults** for that group, then change it. Turn it back on to follow the defaults again.

## Hide surrounding art

When other paint around your template makes it hard to read, choose **Hide art outside templates** on the panel's rail. Painted pixels stay visible wherever a visible template asks for a pixel, so you still see your progress. Everything else, including paint in the template's transparent gaps, disappears. Choose **Show art outside templates** to bring it back.

<!-- capture: The same template before and after Hide art outside templates: busy art around it and in its transparent gaps, then only the template area left. Crop both to the same patch. -->

## When templates overlap

Where two visible templates cover the same pixel, only the top one draws, gets markers and counts toward progress. The lower template's pixels under it disappear from the map and from the progress your browser counts. A server template on the world map takes its progress from the server, so its numbers don't change. To work on the lower one, hide the top template, or choose **Show only this** in the lower template's menu to hide the rest of its folder. [Organise your library](Organise-your-library#choose-which-template-is-on-top) explains which template is on top and how to change it.

## Measure a distance

1. Choose **Measure a distance** on the right edge of the map.
2. Drag from the first pixel to the last. The label shows the pixels across and down, then the straight-line distance in pixels and [tiles](Glossary#tile).
3. Click or tap without dragging to clear the line. Press Escape or choose **Stop measuring (Esc)** to put the tool away.

<!-- capture: A measured line across part of a template with its label showing across, down and distance. Crop to the line and label. -->

To see where each 1,000 × 1,000 pixel tile ends, choose **Show tile borders** on the panel's rail, or turn on **Tile borders** in [**Settings → Painting**](Settings-and-shortcuts#painting).
