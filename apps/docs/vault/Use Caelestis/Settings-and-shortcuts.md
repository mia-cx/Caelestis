---
title: Settings and shortcuts
---

Open **Settings** at the foot of the Caelestis panel rail. The extension's moon in the browser toolbar also opens global settings. Changes there apply to open Wplace tabs.

## Servers

Each server has an address and can have its own access token. Expand its entry to see the backend version. Its status tells you whether it is connected, needs a token, or cannot be reached.

![Two connected servers listed under the address field, each with its backend version.](images/settings/server-connection.png)

[Connect to a server](Connect-to-a-server) walks through adding an address and token. **Disconnect** removes this browser's connection.

An administrator connection also shows [access-token management](Authentication-and-tokens#create-a-token). For details on what each connection sends, read the [privacy policy](https://caelest.is/legal/privacy/).

## Features

Open **Settings → Features** on Wplace to switch a map tool, marker, painting aid or charge widget on or off. Changes apply in open Wplace tabs without a reload. Switching a feature off stops it, removes its controls from the screen and the hidden tray, and releases its shortcuts. Switch it back on to restore its controls wherever your [layout](Wplace-panel#edit-layout) puts them.

## Painting

**Middle-click colour order** chooses whether colour navigation visits unpainted or mismatched pixels first. It uses the template under the viewport centre, or the nearest template when the centre is empty.

Hold Shift with Space to paint unfinished pixels of the selected colour. By default, the brush waits at a skipped pixel until the path from there is clear. **Paint past skipped pixels** under [Dangerous settings](#dangerous-settings) keeps it painting.

## Notifications

These switches control toast messages inside Wplace.

| Setting | Messages |
| --- | --- |
| Template regressions | A template loses progress. |
| Sustained griefing | Damage continues over time. |
| Userscript updates | The userscript found an update on GitHub. The extension receives updates through its store. |
| Action feedback | Routine progress and success messages. Errors and action warnings still appear. |

## Sharing and painters

| Setting | Effect |
| --- | --- |
| Report my activity | Sends paint reports to servers with templates on the painted tile. Reports can include pixels outside the artwork. |
| Share tiles | Sends the whole fetched tile to servers with templates on it. |
| Share where I am | Shares your viewport and paint drafts while this tab is open. |
| Show other painters | Shows or hides painters and claims on your map. |
| Show painters' viewports | Shows where painters are looking and what they have drafted. |
| Fill painters' viewports | Tints inside their viewports. Off shows only the edges. Off by default on touch screens. |
| Show region claims | Shows saved claim regions. Your own claim fill steps aside under the pointer. |
| Claims only while painting | Shows claims only while Wplace's paint drawer is open. |

![The separate contribution, presence, viewport, and claim switches.](images/settings/sharing.png)

Turning off **Show other painters** changes what you see. Turn off **Share where I am** to stop sharing your own viewport and drafts.

To keep using claims or a capture lobby without showing your viewport and drafts to painters outside your lobby, switch off **Other painters** under **Settings → Features**.

## Keyboard shortcuts

Press `Shift+/` to open the keyboard reference. It lists the bindings currently assigned, including any you changed.

![The current keyboard bindings in the reference window.](images/settings/shortcut-reference.png)

To rebind an action, open **Settings → Keyboard shortcuts** and click its key control. Press the key or combination you want. Press Escape to cancel.

Assigning a key already in use removes its previous assignment. **Reset** restores the default bindings.

![Shortcut rows with their key controls, with the previous and next unfinished colour bindings greyed out.](images/settings/rebinding.png)

On the Territory Weekend arena, `B` opens **Paint** and `Shift+B` opens **Swap shade**. See how to [join a capture lobby](Territory-event-capture-lobbies) or [run an event server](Event-servers). With **Paint key commits drafts** on, the same key submits its open panel.

## Wplace appearance and performance

In Wplace's accessibility settings, **FalseType font** changes the font and **Caelestis cursors** changes the pointer artwork. Both switches also appear in the extension popup. Choose your colour-blind filter and strength in Wplace. Caelestis follows them on the map, in the panel and in menus, colour pickers and dialogs.

Under **Wplace performance**, **Stop idle redraws** and **Settle event outlines** reduce map redraws. **Download changed tiles only** checks visible tiles for changes between full refreshes. **Reload drafted tiles only** refreshes tiles affected by draft edits. **Pick from loaded tiles** lets Wplace's colour picker read the tile already on screen instead of downloading it again. **Skip identical tile reads** avoids reading the same pixels twice. **Pause hidden marker animations** pauses the event marker animation while it is hidden.

![The seven Wplace performance switches, all on.](images/settings/wplace-performance.png)

## Diagnostics

**Debug logging** adds console detail for investigating a problem. Enable it before reproducing a bug, then turn it off afterward.

![The Debug logging switch under Diagnostics.](images/settings/diagnostics.png)

**Performance profiling** records Caelestis CPU, GPU, and buffer measurements. While enabled, it adds measurement overhead. Its controls let you reset or copy the profile.

Before sharing logs or profiles, remove tokens and private information. See [Troubleshooting](Troubleshooting#report-a-bug).

## Dangerous settings

On the world map, each switch enables an action that sends simulated input to Wplace. All switches start off. Wplace records the listed Pawtect flags with paint submissions.

| Switch | What it does | Wplace flags |
| --- | --- | --- |
| **Keep picking while dragging** | Holding the middle button picks each template colour it passes, so Space paints the template as you drag. | `UntrustedPalette`, `UntrustedPointer` |
| **Update cursor after flying** | When a flight, jump or pan ends under a still mouse, Wplace's hover square and Space target move to where the mouse points. | `UntrustedPointer` |
| **Paint past skipped pixels** | Shift+Space keeps painting beyond pixels it skips. | `UntrustedPaintHold`, `UntrustedPointer` |
| **Cycle unfinished colours** | The previous- and next-colour keys select a colour. | `UntrustedPalette` |
| **Paint key commits drafts** | The paint key (B) commits an open draft. | `UntrustedPaintSubmit` |

Each description shows your assigned keys. Wplace's picker and middle-click pick read the template colour without any switch. The colour cycling bindings appear grey under **Keyboard shortcuts**. The paint key opens the drawer. Use Wplace's paint button to submit the draft.

![The five Dangerous settings switches, all off, each with its Pawtect flags.](images/settings/dangerous-settings.png)

On an alliance HQ, avatar or banner, these controls work inside the editor regardless of the world-map switches. If Wplace's world paint drawer is open underneath, **Paint past skipped pixels** still needs its world-map switch.
