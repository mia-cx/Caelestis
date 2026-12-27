---
title: Settings and shortcuts
order: 1
aliases:
  - use-caelestis/settings-and-shortcuts
---

Every Caelestis setting and keyboard shortcut, in the order the **Settings** pages list them.

To open Settings on Wplace, click the Caelestis moon beside **Favorite places** to open the panel, then choose **Settings** at the foot of the panel rail. The top level lists these pages: **Servers**, **Features**, **Notifications**, **Other painters**, **Privacy and sharing**, **Painting**, **Keyboard**, **Accessibility**, **Performance** and **About**. Some rows show a short summary, such as how many servers you have or how many features are on. Choose a page to open it, and use the back button in the panel header to return.

![The Settings top level with ten pages: Servers (2 servers), Features (All on), Notifications (1 on), Other painters (On), Privacy and sharing, Painting, Keyboard, Accessibility, Performance (7 of 7 fixes) and About with the installed version.](images/settings/settings-top.png)

The extension's button in the browser toolbar opens a popup with the settings that apply to every Wplace tab. It names some groups differently: **Contribution** and **Painters** hold the switches of **Privacy and sharing** and **Other painters**, **Map** holds **Tile borders**, and **Dangerous settings** is the **Danger zone**. A change in the popup applies to open Wplace tabs straight away.

## Servers

**Settings → Servers** lists the servers you connect to, up to 32. To add one, type its address in the field and choose **Add**. [Join your group's server](Join-your-groups-server) walks through it.

Each server's row shows its name and backend version. A **token** badge means the server wants an access token. An **offline** badge means Caelestis couldn't reach it. **Older than this userscript expects** means the server needs an update from whoever runs it.

Click a server's name to open its page:

- The token field and **Connect** save your access token. Once you're connected, the button reads **Update**.
- The line under the field says what your token allows. **Your token can change this server.** means an **Admin** token. **Your token can read this server.** appears for both **Read** and **Report** tokens, so it doesn't tell you whether you can paint with the group.
- With an administrator token, **Access tokens** lists the server's tokens and lets you create and delete them. See [Invite painters](Invite-painters#create-a-token).
- **Disconnect** removes this browser's connection to the server.

![Settings → Servers with the address field and Add, Moonlit Pixels connected with its backend version, and Northside Crew with a token badge.](images/settings/servers.png)

## Features

**Settings → Features** switches whole Caelestis features on or off. Every feature starts on. A change applies in open Wplace tabs without a reload.

Switching a feature off stops it, removes its controls from the map and from the **Hidden** tray in [Edit layout](Arrange-your-controls#edit-layout), and frees its keyboard shortcuts. Switch it back on to bring its controls back where your layout keeps them. Hiding a control in Edit layout is different: the feature keeps running, and its shortcuts still work.

| Group | Feature | What switching it off removes |
| --- | --- | --- |
| Map | **Tile borders** | The tile borders button and the lines it draws. |
| Map | **Hide art outside templates** | The button that hides Wplace's art around your templates. |
| Map | **Other painters** | Other painters' name tags, viewports and drafts on the map. Region claims keep working. |
| Map | **Claims** | Region claims and the claim editor. |
| Map | **Capture lobby** | The lobby card for Territory Weekend captures. |
| Map | **Measure** | The measuring tool. |
| Map | **Friends** | Your [friends list](Friends) and friends' notes on Wplace's pixel card. |
| Map | **Finish calendar** | The calendar of when each server template finishes at its pace. |
| Map | **Christmas challenges** | The [list of sticker challenges](Paint#find-christmas-challenges) in villages you've seen in this tab. Available through December 2026. |
| Markers | **Selected colour** | **Show only the selected colour** and `S`, which hide every colour but the one selected in Wplace's paint drawer. |
| Markers | **Mismatch markers** | Markers on pixels painted the wrong colour. |
| Markers | **Target markers** | Markers on unfinished pixels that need the colour selected in Wplace's paint drawer. |
| Markers | **Overflow markers** | Markers on [drafted](Glossary#draft) pixels a template doesn't need. |
| Painting | **Pick from templates** | Wplace's colour picker and a middle click reading the template's colour. |
| Painting | **Shift paint** | Holding Shift to paint only the pixels a template still needs. |
| Painting | **Palette progress** | The count of pixels left in each colour, on Wplace's palette. |
| Painting | **Event Erase button** | The Erase button in an event's paint panel. |
| Painting | **Keyboard shortcuts** | Every Caelestis shortcut on this page. |
| Charges | **Charge countdown** | The "Full in" countdown above Wplace's Paint button. See [Charge and level reminders](Charge-and-level-reminders). |
| Charges | **Level calculator** | The level calculator in Wplace's profile menu. |

![Settings → Features, Map and Markers groups, every switch on.](images/settings/features-map-markers.png) ![Settings → Features, Painting and Charges groups, every switch on.](images/settings/features-painting-charges.png)

## Notifications

**Settings → Notifications** chooses which toast messages appear inside Wplace. Only **Userscript updates** starts on.

| Switch | Shows a message when |
| --- | --- |
| **Template regressions** | A template loses progress. |
| **Sustained griefing** | Damage to a template continues. |
| **Userscript updates** | A new Caelestis version is on GitHub. Only the userscript has this switch, because the extension updates through its store. |
| **Action feedback** | An action makes progress or succeeds. Errors and action warnings always appear. |

## Other painters

**Settings → Other painters** changes what you see of other painters on the map: **Show other painters**, **Show painters' viewports**, **Fill painters' viewports**, **Show region claims** and **Claims only while painting**. None of them changes what others see of you. [Control what you share](Control-what-you-share#other-painters) explains each switch. `Q` switches **Show other painters** too.

## Privacy and sharing

**Settings → Privacy and sharing** controls what your browser sends to the servers you connect to: **Share where I am**, **Report my activity** and **Share tiles**. All three start on. [Control what you share](Control-what-you-share#privacy-and-sharing) explains what each one sends.

## Painting

**Settings → Painting** holds:

- **Tile borders**: lines where each 1,000 × 1,000 pixel tile of the map ends. The tile borders button on the map switches this too.
- **Middle-click colour order**: which pixels colour navigation visits first, **Unpainted, then mismatched** or **Mismatched, then unpainted**. It uses the template under the centre of the screen, or the nearest template when the centre is empty.
- **Danger zone**, below.

### Danger zone

**Settings → Painting → Danger zone** has five switches, all off by default. Each one lets Caelestis simulate input on Wplace, such as a click on the palette or a key press.

> [!WARNING]
> These switches trip flags in Pawtect, Wplace's anticheat, which Wplace sends with every paint. The flags don't get you banned automatically, especially on a high-trust account with no other sign of rule-breaking. Caelestis can't guarantee they never will, so the switches start off. With all of them off, Caelestis trips no Pawtect flags.

| Switch | What it does | Pawtect flags |
| --- | --- | --- |
| **Keep picking while dragging** | Holding the middle mouse button picks each template colour it passes, so `Space` paints the template as you drag. A middle click on a drafted pixel then takes the template colour, not the draft's. | `UntrustedPalette`, `UntrustedPointer` |
| **Update cursor after flying** | When a flight (`F`), jump or pan ends under a still mouse, Wplace's hover square and `Space` target move to where the mouse points. | `UntrustedPointer` |
| **Paint past skipped pixels** | `Shift+Space` keeps painting past pixels it skips. Without it, the brush waits at a skipped pixel until the path ahead is clear. | `UntrustedPaintHold`, `UntrustedPointer` |
| **Cycle unfinished colours** | `A` and `D` select the previous and next unfinished colour by clicking the palette. | `UntrustedPalette` |
| **Paint key commits drafts** | `B` and `Shift+B` commit an open paint draft or shade swap by clicking Wplace's **Paint** or **Swap shade** button. | `UntrustedPaintSubmit` |

The switch descriptions show your own keys if you changed them. With **Cycle unfinished colours** off, its two keys are greyed out under [Keyboard](#keyboard). With **Paint key commits drafts** off, `B` still opens the paint drawer, and you submit with Wplace's own **Paint** button. Wplace's colour picker and a middle click read the template colour without any switch.

On an alliance HQ, avatar or banner, all five actions work without their switches, because Wplace doesn't check for simulated input there. The one exception: if Wplace's world paint drawer is open underneath the editor, **Paint past skipped pixels** still needs its switch.

![Settings → Painting → Danger zone: the warning about Pawtect flags, then five switches, all off, each with its keys and the flags it trips.](images/settings/danger-zone.png)

## Keyboard

Press `?` (`Shift+/`) or `` ` `` on Wplace to open the keyboard reference. It lists every action with the keys assigned to it now, including any you changed.

![The keyboard reference over Wplace, listing the Painting and Overlay keys, including Shift+B for Open or commit shade swap, beside a keyboard map.](images/settings/keyboard-reference.png)

To change a key, open **Settings → Keyboard** and select the action's key. Press the new key or combination. Press `Escape` to keep the current one.

- A key that belongs to another action moves to the one you chose. The page says which action lost it.
- The **×** beside a key removes it, and the action shows **Not set**.
- **Reset** restores every default key.
- Switching off **Keyboard shortcuts** under [Features](#features) turns off every key below.

![Settings → Keyboard with Jump to selected colour waiting for a key, and Previous and Next unfinished colour greyed out.](images/settings/keyboard-recording.png)

These are the default keys. On a Mac, `Ctrl` is `Cmd`.

| Group | Action | Default key |
| --- | --- | --- |
| Painting | Previous unfinished colour | `A` |
| Painting | Next unfinished colour | `D` |
| Painting | Open or commit paint draft | `B` |
| Painting | Open or commit shade swap | `Shift+B` |
| Painting | Cancel paint draft | `Escape` |
| Painting | Jump to selected colour | `F` |
| Painting | Hold to peek at the map | `G` |
| Painting | Undo drafted pixels (hold) | `Ctrl+Z` |
| Painting | Redo drafted pixels (hold) | `Ctrl+Shift+Z` |
| Overlay | Caelestis panel | `C` |
| Overlay | Light / dark theme | `N` |
| Overlay | Claim mode | `M` |
| Overlay | Other painters and claims | `Q` |
| Overlay | Toggle contrast rings | `R` |
| Overlay | Selected colour only | `S` |
| Overlay | Template display menu | `T` |
| Overlay | Template visibility | `V` |
| Overlay | Mismatch markers | `W` |
| Overlay | Selected-colour markers | `X` |
| Overlay | Overlay opacity 20%, 40%, 60%, 80%, 100% | `1` to `5` |
| Overlay | Keyboard shortcuts | `` ` `` or `Shift+/` |

In a Caelestis confirmation, such as **Delete**, `Enter` confirms and `Escape` cancels. These two keys aren't on the Keyboard page.

## Accessibility

**Settings → Accessibility** holds:

- **Dark theme**: switches Wplace's own theme, and Caelestis follows it. `N` switches it too.
- **FalseType font**: a pixel font for Wplace's text. It starts on.
- **Caelestis cursors**: Caelestis pointer artwork on Wplace. It starts on.

**FalseType font** and **Caelestis cursors** also appear in Wplace's own **Settings → Accessibility** and in the extension popup. They have no effect while Wplace's **Legacy UI** is on, and **Caelestis cursors** has none while Wplace's **Use native OS cursor** is on.

To use a colour-blind filter, choose it and its strength in Wplace's settings. Caelestis follows it on the map, in the panel, and in its menus, colour pickers and dialogs.

## Performance

**Settings → Performance** holds fixes for waste in Wplace's own client. Each fix starts on. Turn one off if Wplace looks or behaves wrong with it.

| Fix | What it does |
| --- | --- |
| **Stop idle redraws** | Stops Wplace redrawing the whole map every frame for its hover crosshair when nothing moves. The crosshair still follows the pointer. |
| **Settle event outlines** | Stops Wplace re-sorting the event outline's layers on every map update. |
| **Download changed tiles only** | Every few seconds, checks each visible tile and downloads only the ones that changed. Every tile still downloads again about once a minute. |
| **Reload drafted tiles only** | Placing or erasing a draft pixel reloads only the tiles whose drafts changed. |
| **Pick from loaded tiles** | Wplace's colour picker reads the tile already on screen instead of downloading it again. |
| **Skip identical tile reads** | Caelestis doesn't read a tile's pixels again when Wplace downloads an identical copy. |
| **Pause hidden marker animations** | Stops the event marker's animations while it is hidden, zoomed in. |

**Visible marker limit** sets how many markers of each kind Caelestis sends to your graphics card for the area on screen. The default is 16,384, and the choices run from 4,096 to 131,072. When more markers than that are in view, Caelestis draws only a sample of them. Lower the limit if the map stutters with many markers on screen. Raise it to see every marker over a wider area, at a higher cost.

![Settings → Performance with all seven fixes on and Visible marker limit at 16,384.](images/settings/performance.png)

## About

**Settings → About** shows your Caelestis version, labelled **Extension** or **Userscript**.

**Show**, beside **Guide**, opens the guide from your first run again: what each button does, and where to [arrange them](Arrange-your-controls).

When the extension and the userscript are both installed in this browser, About also shows **Import from userscript** and **Send to userscript** (or **Import from extension** and **Send to extension**). They move your servers and settings from one copy to the other. See [Install Caelestis](Install#move-from-the-userscript-to-the-extension).

### Diagnostics

**Settings → About → Diagnostics** helps when you report a bug.

- **Debug logging** writes more detail to the browser console. Turn it on, reproduce the problem, then turn it off.
- **Performance profiling** measures Caelestis's CPU and GPU time and its known buffers, at a small cost while it runs. **Reset** starts the measurements over, and **Copy report** copies them.

Remove tokens and private information before you share logs or a profile. See [Report a bug](Troubleshooting#report-a-bug).

![Settings → About → Diagnostics with Performance profiling on, its CPU, GPU, memory and frame measurements, and Reset and Copy report.](images/settings/diagnostics.png)
