---
title: Moderate painters
order: 4
---

<!-- story: As a group lead, I want to ban painters and spot people using several accounts, so that I can protect our artwork from griefers. -->
<!-- findings: F-ES2, N46, N79, A63 -->

## Ban a painter

Connected with an administrator token, you see a ban button beside each painter in the Painters drawer. Banning blocks the painter's Wplace account and the browser it connected from, so their other accounts in that browser are blocked too. While they're banned, they see no one's viewport, draft or capture lobby where the ban holds. Their open connections there end at once. A ban never revokes a token, since painters share them.

There are two kinds of ban:

- **Ban from event** keeps the painter off the event's canvas. It's offered only on an event server.
- **Ban from server** keeps the painter off every canvas of that server, in every season, and also closes the server's live template updates to their browser.

You can also right-click a painter's viewport on the map. The menu lists every painter whose viewport or draft is under the pointer; point at one for **Fly to** and the bans you can give them. A right-drag rotates the map as usual.

Banned painters are listed under **Banned** in the same drawer, each with the kind of ban. **Unban** lets them connect again. An administrator token always connects, so you can lift a ban even from a banned browser.

## Find linked accounts

As a server administrator, you can check whether one person paints on several Wplace accounts.

1. Connect the dashboard with an administrator token.
2. Choose **linked accounts** in the footer.
3. Review the groups under **Shared by several accounts**. **Same browser** is the strongest sign: both accounts reported one browser profile. **Same network** can also be a shared household, school or VPN. **Same machine info** only means the same browser version, platform and language, which many people share. Each browser reports its own Wplace ID, so treat a match as a lead and confirm it before you act on it.
4. Search **Accounts** by name or Wplace ID to see every device an account used.

Every server keeps these records, whenever a painter's browser opens a live connection to it. For each Wplace account, the server keeps its Wplace ID, its display name and, for each browser and network it connected from, the browser's hashed identifier, a keyed hash of its IP address, and the browser details it sends: `User-Agent`, `Accept-Language`, `Sec-CH-UA`, `Sec-CH-UA-Platform` and `Sec-CH-UA-Mobile`. It also keeps when each was first and last seen and how many times it connected. The IP address itself is never stored. Records are deleted 30 days after their last connection.

On Cloudflare the IP comes from Cloudflare's edge. On Node, set `CLIENT_IP_HEADER`, or `server.clientIpHeader` in [Helm](Kubernetes-with-Helm), to the header your reverse proxy sets, such as `x-forwarded-for`. Until then, every network shows as unknown.
