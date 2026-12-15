---
title: Prepare an image
order: 3
aliases:
  - use-caelestis/template-studio
---

Turn any image into a template in Wplace's colours, at the size and place you want, and check how it will look before you save it. The template studio does this on the map itself, so you see the result over the real canvas.

## Make a template from an image

1. On Wplace, open the Caelestis panel with the moon. Right-click **Local** or a folder, or press its **⋮** menu button, and choose **Create from image**. The template is saved in that folder. To save it into a server folder, you need an [administrator connection](Share-and-publish-artwork) to that server.
2. Drop an image onto the studio, choose **Choose file**, or choose **Paste**. To use an image from the web, enter its **Image address** and choose **Load**.

   ![The studio's empty canvas with Choose file, Paste and the Image address field.](images/studio/picker.png)

   <!-- capture: recapture the studio's empty canvas with Choose file, Paste and the Image address field, under the current toolbar with Opacity. -->


3. To use only part of the image, choose **Crop** on the toolbar. Drag the crop handles or type the crop size, then choose **Apply**.

   ![A photo of a dog with crop handles drawn below the sky, the crop dimensions and Apply.](images/studio/crop.png)

   <!-- capture: recapture the crop view in the current studio, with the Content control and the current toolbar with Opacity, crop handles below the sky, the crop dimensions and Apply. -->


4. Set the size in the **Size** window. The image starts in the middle of your view at one map pixel per image pixel, so a photo starts far too large. Change **Scale**, or type the width and height in map pixels. You can also drag the handles on the map: corner handles keep the proportions, edge handles stretch one side, and Shift swaps the two. Every pixel of the result costs one charge, so a smaller template finishes sooner.

   ![The Size window at 20% scale with Resample and Position beside the pixelated preview.](images/studio/size.png)

5. Check the colours in the **Palette** window. The studio starts with **Owned**, the colours your Wplace account can paint, once Wplace reports them. Choose **Free** to keep to the colours every account has, or **All** to plan for colours you will buy.
6. Drag the image on the map to where it should go.
7. Check the name in **Template name**. The studio fills in the file's name. Choose **Save**. The template appears in the folder you chose in step 1.

<!-- capture: The studio toolbar with a name entered and Save outlined, above a finished preview on the map. Show the current toolbar: name, size and colour count, Replace image, Crop, Opacity, undo and redo, Panels, Cancel and Save. Crop to the toolbar and the preview. -->

Changed your mind about the source? **Replace image** loads another one and keeps your colour and effect settings. **Undo** and **Redo** step through your edits.

### If the image doesn't load

- If **Paste** says it can't read the clipboard, press Ctrl+V (⌘V on a Mac) anywhere in the studio outside a text field.
- If **Load** says the site doesn't let other pages load its images, download the image and choose the file instead.
- The studio takes images up to 64 MiB. If an image is too large, shrink or crop it in another app first.

## Make it look right in Wplace's colours

Wplace has a fixed palette, so the studio swaps each pixel for the closest colour you can paint. Find what you see in the preview below and use the fix beside it. Each window opens from **Panels** on the toolbar.

| The preview looks… | Try this |
| --- | --- |
| Full of colours you can't paint | In **Palette**, choose **Owned**. Click single swatches to drop or add a colour. |
| Too dark, washed out or flat | In **Effects**, open **Add effect…** and add **Levels**. Raise **Input black** to deepen the darks, lower **Input white** to brighten the lights, and move **Midtones** for everything between. **Brightness and contrast** and **Exposure** are simpler versions. |
| Dark areas lose their detail | Add **Curves** and drag the curve up near its dark end. To change only the shadows, open the effect's **Mask**, choose **Tones** and lower **Midtones** and **Highlights**. |
| Off in colour: too warm, too blue, too grey | Add **White balance** or **Hue and saturation**. |
| Smooth gradients break into hard stripes | In **Dither**, choose an **Algorithm**, such as **Floyd–Steinberg**. Dithering mixes two palette colours in a pattern so the eye sees the colour between them. Lower **Strength** if it looks noisy. Keep **None** for flat art and logos, which look cleaner with solid colours. |
| Skin, sky or other areas match to the wrong colour | In **Colour**, try another **Matching** method. The default, **OKLab**, follows how people see colour differences and suits most images. **Palette fit** in **Effects** shifts the whole image towards the palette instead. |
| Soft edges of a transparent image turn into stray pixels | In **Colour**, under **Transparency**, choose how **Alpha** treats half-transparent pixels. **Matte** blends them against a colour you choose. |

![A Levels effect with raised input black, lowered input white and brighter midtones, beside the adjusted preview.](images/studio/effects-levels.png)

![Floyd–Steinberg dithering at full strength with Placement and Serpentine scan, beside the dithered preview.](images/studio/dither.png)

Effects apply from top to bottom. Each one has an eye button to switch it off for a moment, and buttons to move it up or down, reset it, or remove it.

### Check the result before you save

- Open **Opacity** on the toolbar and lower it to see the canvas under the preview. The studio remembers this for next time.
- Zoom the map in to paint scale. A preview that looks fine zoomed out can hide single stray pixels.
- To compare the result with the source in numbers, open **Scopes**. Under **Show**, pick **Source**, **Effects** or **Output**. A **Histogram** shows how much of the image is dark or light, so you see whether an effect crushed the shadows.

<!-- capture: The Opacity popover open under its toolbar button, with the preview at about 50% over the map. Crop to the toolbar and part of the preview. -->

![The Scopes window showing red, green and blue histograms for the source and output.](images/studio/scopes.png)

## Arrange the workspace

Open **Panels** to show or hide a window. Drag a window by its header to move it. Drag a tab onto another window to dock them together.

On a phone, the windows become tabs in a sheet at the bottom of the screen. Tap a tab to open it, and tap it again to see more of the canvas.

![The Panels menu with every window ticked except Scopes.](images/studio/panels.png)

<!-- capture: recapture the desktop studio workspace with the current toolbar, including Opacity, and the Panels menu open with every window ticked except Scopes. -->


<!-- capture: The studio at phone width with the bottom sheet open on the Size tab and the preview above it. Crop to the phone screen. -->
