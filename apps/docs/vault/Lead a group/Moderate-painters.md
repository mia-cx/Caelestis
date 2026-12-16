---
title: Moderate painters
order: 4
---

Keep griefers off your server: ban a painter, and check whether one person paints on several Wplace accounts. You need an **Admin** token for the server.

## Ban a painter

1. Connect to the server with your **Admin** token.
2. Open the Caelestis panel and open the **Painters** drawer at its bottom.
3. Click **Ban from server** beside the painter.

You can also right-click a painter's [viewport](Glossary#viewport) on the map. The menu lists every painter whose viewport or draft is under the pointer. Point at one for **Fly to** and **Ban from server**. Right-dragging still rotates the map.

![The right-click menu over a painter's viewport, listing Juniper and Kestrel, with Juniper's Fly to and Ban from server.](images/collaboration/painter-menu.png) ![The Painters drawer with Kestrel under Banned and Unban beside the name.](images/collaboration/banned-list.png)

A ban blocks the painter's Wplace account and the browser it connected from, so their other accounts in that browser are blocked too. Their connections to your server end at once. While banned, they see no one's viewport or draft, and they stop getting your server's template updates. The ban covers every season on that server.

A ban never deletes a token, since painters may share one. An **Admin** token is never blocked, so you can lift a ban even from a banned browser.

On an event server, **Ban from event** also appears. It keeps the painter off that event's map only.

### Lift a ban

Banned painters are listed under **Banned** in the **Painters** drawer, each with the kind of ban. Click **Unban** to let them connect again.

## Find linked accounts

Every server records which Wplace accounts connect from which browser and network, so you can spot one person on several accounts.

1. Open your group's dashboard and connect it with your **Admin** token, as [Connect the dashboard](Dashboard#connect-the-dashboard) explains. On a Cloudflare deployment, enter the backend Worker's address as **Server URL**.
2. Click **linked accounts** at the bottom of the page.
3. Review the groups under **Shared by several accounts**:
   - **Same browser** is the strongest sign: both accounts reported one browser.
   - **Same network** can also be a household, a school or a VPN.
   - **Same machine info** only means the same browser version, platform and language, which many people share.
4. To see every browser and network one account used, search **Accounts** by name or Wplace ID.

<!-- capture: The dashboard's Linked accounts page on a demonstration server, with one group under Shared by several accounts marked Same browser and the Accounts search below. Demonstration names and IDs only. -->

Treat a match as a lead, not proof. Each browser reports its own Wplace ID, so confirm before you ban.

### What the server keeps

Each time a painter's browser opens a live connection, the server keeps their Wplace ID and name, a random ID for the browser, a scrambled form of their IP address, and the browser details it sends: `User-Agent`, `Accept-Language`, `Sec-CH-UA`, `Sec-CH-UA-Platform` and `Sec-CH-UA-Mobile`. It also keeps when each was first and last seen, and how often. It never stores the IP address itself, and it deletes each record 30 days after the last connection. [Control what you share](Control-what-you-share) tells painters the same.

### Every network shows as unknown

A server behind your own reverse proxy needs to be told which header holds each painter's IP address. Until then, every network shows as unknown. [Let your group reach it](Let-your-group-reach-it#pass-on-visitor-ip-addresses) shows the setting for Docker and Kubernetes.
