---
title: See other painters and claim areas
order: 2
---

See where others in your group are painting, and mark your own area so nobody paints over you. All of this needs a connection to your group's server. If you don't have one yet, [join your group's server](Join-your-groups-server) first.

Pick the tool that fits how long you need the area:

| You want to | Use | It lasts |
| --- | --- | --- |
| Say you're working on a whole template | [A favourite](#favourite-a-template) | Until you remove it |
| Hold a patch while you paint right now | [A quick claim](#claim-an-area-for-this-painting-session) | Until you close the paint drawer |
| Reserve an area for the coming days | [A region claim](#draw-a-region-claim) | 30 days, renewed while you keep connecting |

## See who's painting nearby

1. Open the Caelestis panel and open the **Painters** drawer at its bottom. It lists painters near the part of the map you're looking at. Each one shows **browsing**, or how many pixels they're painting.
2. Click the fly button beside a name to go to them. It flies to the pixels they're drafting, or to the area they're looking at if they aren't painting.

<!-- capture: The Caelestis panel with the Painters drawer open: two painter rows (one "painting 42 px", one "browsing") with their fly buttons, the Claim a region button, and one claim under Your claims. Use demonstration names. Crop to the drawer. -->

Other painters' [viewports](Glossary#viewport) show on your map as coloured outlines, and their drafted pixels show inside them. The server finds painters near your own viewport, so both of you share where you are. These settings must be on, and all are on by default:

- **Settings → Privacy and sharing → Share where I am**, for both of you. Your Wplace tabs must be in front too: a hidden tab stops sharing.
- **Settings → Other painters → Show other painters**, for you to see them. The **Show other painters and claims** button on the map and `Q` switch it too.

[Control what you share](Control-what-you-share) explains both pages.

## Favourite a template

A favourite tells your group you're working on a whole template.

1. Sign in to Wplace. For a server template, connect with a **Report** or **Admin** token. The template must be published.
2. Right-click the template in the Caelestis panel and choose **Favourite**.
3. Open the **Favourites** drawer at the bottom of the panel to find your favourites again.

The template's icon in the panel shows how many people favourited it. Click the icon to see who. To drop a template, choose **Unfavourite**. A favourite on a Local template stays in your browser, and nobody else sees it.

### Assign a template to a painter

If you're an administrator, you can favourite a template on someone's behalf.

1. Click the template's icon in the panel.
2. Choose **Assign someone…**.
3. Enter their **Wplace username** and **Wplace #ID**, the number after `#` on their pixel card, then choose **Assign**.

To take them off it, click the × beside their name in the same list. In the **Favourites** drawer, switch on **Show everyone's favourites** to also list templates that other painters favourited, or that someone assigned, on the servers you administer.

<!-- capture: A published template's claims list open from its icon in the panel, showing one painter with the × beside their name, Favourite, and Assign someone… expanded with the Wplace username and Wplace #ID fields and Assign. Demonstration names only. -->

## Claim an area for this painting session

A quick claim holds a rectangle while you paint. Before you start:

- **Share where I am** is on.
- **Claims** is on in **Settings → Features**.
- You're connected to your group's server with a **Report** or **Admin** token, and its row in **Settings → Servers** has no **offline** badge.

Without these, `Ctrl`-drag does what it does in Wplace without Caelestis.

1. Open Wplace's paint drawer.
2. Hold `Ctrl` and drag a rectangle on the map. Use `Ctrl` on a Mac too, not `Cmd`.
3. To remove a rectangle, hold `Ctrl` and click inside it.

Your quick claims disappear when you close the paint drawer, whether you painted or cancelled, and when you close the tab.

<!-- capture: A GIF of five seconds or less: the paint drawer open, Ctrl held, a rectangle dragged out on the map, then Ctrl-click inside it to remove it. -->

## Draw a region claim

A region claim reserves any shape for days. Before you start:

- Sign in to Wplace.
- Connect to a server that shows other painters, with a **Report** or **Admin** token.
- Be on the world map. Alliance canvases have no claims.
- If you're connected to several servers, they must all be for the same Wplace [season](Glossary#season).

If something is missing, **Claim a region** is greyed out, and pointing at it tells you what to do. The button doesn't check your token's scope. With only a **Read** token, the editor opens, but the claim reaches no server, and Caelestis reports **No compatible server is connected. The claim will retry.** Ask your lead for a **Report** token.

1. Click **Claim a region** on the map's right edge. It's also in the **Painters** drawer, and `M` opens it.
2. Choose a drawing tool on the left: shape, pen, pencil, brush, selection, lasso, eraser or hand. Hold or right-click a tool to see the others in its group.
3. Draw the area you plan to paint. To change a shape, move, resize or rotate it with the selection tool, or drag its points with direct selection.
4. Click **Save claims**. **Cancel** throws your changes away.
5. Check the **Painters** drawer: your claim is listed under **Your claims**. Use its fly button to see it, or **Clear claim** to remove it.

<!-- capture: The claim editor with one shape drawn, its tools on the left and Save claims at the top. Replaces images/collaboration/claim-editor.png. -->

A claim goes to every server you're connected to with a **Report** or **Admin** token that has a template under it. If none has, it goes to every such server for that season. Members of those servers see it on their map. It can cross several templates.

A claim lasts 30 days. Each time you connect to that server with your token, it renews.
