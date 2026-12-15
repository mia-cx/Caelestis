---
title: Find what's left to paint
order: 1
---

Pick a colour, jump to the pixels that still need it, and paint only those. Every [charge](Glossary#charges) then lands where your template needs it. You need a visible template on the map. If you don't have one yet, start with [Your first template](Your-first-template).

## Paint one colour at a time

1. Zoom in until you can see single pixels. Open Wplace's paint drawer.
2. Choose a colour. Either select a swatch in the drawer, or use Wplace's picker on a template pixel, or middle-click it. Both take the template's colour, not the colour painted underneath. On a pixel you already drafted, they take your draft's colour.
3. Read the number on each swatch. It counts the pixels of that colour the template still needs. The template is the one under the middle of your screen, or the nearest one.
4. Press `F` or middle-click the swatch to jump to the next pixel that needs it.
5. Hold Shift while you paint. Shift+click places a pixel only where the template asks for the selected colour. Hold Shift+Space and move the mouse to paint a run of them. The brush stops at pixels it skips and waits until you move past them.
6. Submit your [draft](Glossary#draft), the pixels you placed but haven't sent yet, with Wplace's **Paint** button.

![Wplace's picker used on a template strawberry, with the template's orange selected in the palette and remaining counts on the swatches.](images/painting/native-colour-pick.png)

<!-- capture: A GIF of five seconds or less, current pixel UI: one colour selected, Shift+Space held while the mouse sweeps across a template patch, drafting only the pixels that need that colour and skipping the rest. Crop to the patch. -->

To see where the selected colour belongs before you paint, turn on target [markers](Glossary#markers) with `X`. [Make the overlay readable](Make-the-overlay-readable) covers markers in full.

<!-- capture: A template at pixel zoom with one colour selected in Wplace's paint drawer, cyan target markers on the pixels that still need it, and the remaining count on that swatch. Crop to the template patch and the drawer's swatch row. -->

### If painting doesn't behave as expected

- No counts on the swatches, Shift does nothing, or the picker ignores the template: check **Palette progress**, **Shift paint** and **Pick from templates** in [**Settings → Features**](Settings-and-shortcuts#features).
- After Caelestis moves the map for you, Wplace still paints where your mouse last was. Move the mouse before you paint. **Update cursor after flying** in the [Danger zone](Settings-and-shortcuts#danger-zone) does this for you.
- `F` and middle-click visit unpainted pixels first, then wrong ones. To swap that order, change **Middle-click colour order** in [**Settings → Painting**](Settings-and-shortcuts#painting).
- Where two visible templates overlap, only the top one draws and counts. The count and the jumps skip the lower template's pixels there. To check the lower one, hide the top template or choose **Show only this** in the lower one's menu. [Organise your library](Organise-your-library#choose-which-template-is-on-top) explains which template is on top.

## Keys while you paint

These are the default keys. Press `Shift+/` on Wplace to see the keys you have now, and [rebind them in Settings → Keyboard](Settings-and-shortcuts#keyboard).

| Key | What it does |
| --- | --- |
| `F` | Jump to the next pixel that needs the selected colour. |
| Hold `G` | Hide every overlay while you hold it, to peek at the map. |
| `S` | Show only the selected colour in the overlay. |
| `V` | Show or hide the template in view. |
| `W` | Show or hide mismatch markers. |
| `X` | Show or hide target markers. |
| `1` to `5` | Set overlay opacity from 20% to 100%. |
| `T` | Open the display menu of the template in view. |
| `B` | Open Wplace's paint drawer. |

`1` to `5` change the template in view if it has its own opacity. If it uses the default look, or no template is in view, they change the default, and every template that uses the default changes with it.

`A` and `D` select the previous and next colour the template still needs. They click Wplace's swatches for you, so they stay off until you turn on **Cycle unfinished colours** in the [Danger zone](Settings-and-shortcuts#danger-zone). **Paint key commits drafts** there lets `B` submit a draft too.
