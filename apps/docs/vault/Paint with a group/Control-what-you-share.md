---
title: Control what you share
order: 4
---

Choose what your browser sends to the servers you're connected to, and what you see of other painters. Caelestis sends nothing to a server you haven't connected to. Two pages in Settings hold the switches: **Privacy and sharing** for what you send, **Other painters** for what you see.

## Privacy and sharing

Open **Settings → Privacy and sharing**. All three switches are on by default.

| Switch | What a server receives while it's on |
| --- | --- |
| **Share where I am** | The area of the map you're looking at and the pixels you've drafted. Other painters on that server see them. |
| **Report my activity** | Each paint Wplace accepts: the positions and colours, the time, and your Wplace ID and name. |
| **Share tiles** | The map tiles your browser loads, as images, with your Wplace ID and name. |

![Settings → Privacy and sharing with Share where I am, Report my activity and Share tiles, each with its hint.](images/settings/sharing.png)

**Report my activity** and **Share tiles** go only to a server that has a template on that tile. A [tile](Glossary#tile) is 1,000 × 1,000 pixels, larger than most templates, so a server also gets the pixels around its templates on that tile.

The server compares each tile with its templates, then discards the image. It keeps counts and a record of which pixels match, are blank or have the wrong colour. It also records who sent the tile and when. [Dashboard timelapses](Dashboard#watch-a-timelapse) come from Wplace Museum.

The server uses paint reports to credit contributions and repairs. For 30 days it can [credit pixels that match a later version](Share-and-publish-artwork#replace-the-artwork).

**Share where I am** sends only while the tab is in front. When you switch to another tab, others stop seeing your view and drafts. Your [quick claims](See-other-painters-and-claim-areas#claim-an-area-for-this-painting-session) stay until you close the paint drawer or the tab.

### What a server gets with every switch off

A server still learns some things whenever you're connected to it:

- Your access token, the Caelestis version, and your IP address and browser details, like any website.
- Your Wplace ID and name, each time Caelestis opens a live connection to it.
- A random ID for your browser and each tab.
- The [claims](See-other-painters-and-claim-areas#draw-a-region-claim) you save, and anything you publish or change as an administrator.

For moderation, the server keeps a record of which Wplace accounts connect from which browser and network. It stores a scrambled form of your IP address, never the address itself, and deletes each record 30 days after your last connection. Administrators can see these records, as [Moderate painters](Moderate-painters#find-linked-accounts) explains.

To stop sending anything to a server, open **Settings → Servers**, click the server and choose **Disconnect**. Whoever runs the server decides who sees your data and how long it's kept, so ask them for their privacy policy. The [Caelestis privacy policy](https://caelest.is/legal/privacy/) covers the rest.

## Other painters

Open **Settings → Other painters**. These switches change only what you see. Nothing you send changes.

| Switch | What it does | Default |
| --- | --- | --- |
| **Show other painters** | Shows other painters and claims on your map. The **Show other painters and claims** button on the map and `Q` switch it too. | On |
| **Show painters' viewports** | Shows where they're looking and what they've drafted. | On |
| **Fill painters' viewports** | Tints the inside of their viewports. Off shows only the edges. | On, off on touch screens |
| **Show region claims** | Shows saved claims, yours and theirs. Your own claim's fill steps aside while the pointer is inside it. | On |
| **Claims only while painting** | Hides claims until you open Wplace's paint drawer. | Off |

![Settings → Other painters with Show other painters, Show painters' viewports, Fill painters' viewports, Show region claims and Claims only while painting.](images/settings/other-painters.png)

## Use claims without being seen

To keep claiming areas without showing your view and drafts to other painters, open **Settings → Features**, switch off **Other painters** and leave **Claims** on. You also stop seeing other painters. Your claims still show to everyone, and **Share where I am** must stay on for quick claims.

Caelestis still sends the server the area of the map you're looking at, because the server needs it to find the claims near you. Caelestis marks that area lookup-only, and the server shows it to no one. A server too old to keep it hidden gets no view from you at all, so you won't see other painters' quick claims there.
