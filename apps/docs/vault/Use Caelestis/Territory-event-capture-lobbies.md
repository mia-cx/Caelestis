---
title: Territory event capture lobbies
---

> [!WARNING] Temporary
> This support is only for Wplace's Territory Weekend. It will be removed after the event ends on Monday, 30 November 2026 at 16:00 UTC.

A capture lobby helps your team paint a wall in one timed sequence. Each painter drafts a section of the wall (a *leg*) and waits for their slot to submit it.

## Join a lobby

1. Join a team in Wplace. [Connect to your group's event server](Connect-to-a-server) with a **Report** token, in the browser where you plan to play.
2. Move the map over the event arena. The lobby card appears near the top left only while the event is live and the arena is in view.
3. Lobbies are listed largest first, by their host's name and painter count. Connected to more than one event server? Each server's lobbies are listed under its name. Choose **Join** before a lobby's countdown starts. You can be in one lobby at a time.

To follow a lobby without painting, choose **Watch** instead, also once its countdown has started. You see its members and its wall like everyone in it, under **Watching**, but you never count as a painter and nothing waits for you. Choose **Join** on your row to paint, or **Watch** on your painter row to step back, any time but during the countdown. A painter on an older Caelestis doesn't see who's watching.

You see your own team's lobbies and painters. Administrators see painters from every team, but still see only their team's lobbies. **Nearby painters** shows each painter's team. Dark diagonal stripes distinguish other painters' drafts from territory that's already painted.

## Host a lobby and plan a wall

Choose **New lobby**, under the server you want when you're connected to several. You host it, and your row says **Host**. Only the host runs the lobby; administrators can also run any lobby they join, and choose **Take host** to host one they paint in. If you leave, the member who has been in the lobby longest becomes host.

Centre the map just outside your team's border where you want the wall. Proposals update as you move. Each shows how much territory you'd gain and how many pixels you'd paint.

| Setting | What to choose |
| --- | --- |
| **Plan** | **Max capture** encloses the most ground for your painters' charges. **Balanced**, the default, gives up a little ground for walls that are harder to take back. **Safe** adds pillars from the wall's far side back to your territory, so an enemy who cuts the far side opens one section instead of the whole claim. Safe only proposes a wall that keeps at least a quarter of its claim after the worst single cut. Pillars cost pixels, so the claim is smaller. |
| **Painters** | Size the proposed wall for 1–16 painters. This isn't a limit on who can join. |
| **Anchor guards** | Assign up to half the lobby, rounded down, to protect the wall ends. One guard covers both ends; additional guards alternate ends and have separate zones. |
| **Legs** | **Even** divides the wall among all non-guards. **Reserve** uses the fewest painters who can cover it; the rest stand by without a leg or slot. |
| **Stagger** | Leave 100–2,000 ms between paint steps. Painters working from opposite ends can share a step. |
| **Countdown** | Allow 3–30 seconds from **Start countdown** to the first slot. |
| **Anchor inset** | Start each end of the wall 0–10 pixels inside your territory, 3 by default. Go deeper when the enemy takes your border back quickly: the painter at each end then has more pixels to draft back if it's cut. A deeper inset costs pixels, so proposed walls get shorter. Changing it after **Lock in** sends the lobby back to choosing a wall. An event server on an older Caelestis keeps 3. |
| **Wait for Ready** | Hold **Start countdown** until everyone who paints at a slot, guards included, has chosen **Ready**. A painter on an older Caelestis has no Ready button: their row says **No Ready button**, and the start doesn't wait for them. Off by default. |

To place the wall yourself, choose **Draw a wall** under the proposals. Draw on the map with the claim tools, from your territory out and back to it, then choose **Use wall**. Your wall heads the proposals with what it would gain and paint; choose **Redraw** to change it. Caelestis fills a pencil's diagonal steps, reaches each end into your territory by the **Anchor inset**, and gives guards their zones, as it does for its own walls. It can't be locked in while it gains nothing, while any pixel won't touch your territory when its turn comes, as when the wall reaches your territory at one end only, or while it's longer than a lobby can lock in (960 pixels) or spread over too large an area. After a redraw, or when someone joins or leaves, it reads **Planning…** until its numbers are current.

Your browser remembers these settings for your next lobby. **Plan** only changes the proposals you see, so other members don't see it. Choose **Lock in** beside a proposal to assign one leg per wall painter, at most 60 pixels each. **Needs N more painters** means the wall is too long for the current group. Wait for more painters or choose a shorter wall.

To put the painters with the slowest connection to Wplace first, choose **Order by latency** under the paint order. Painters click Paint by hand and retry until it lands, so the slowest start first and the fastest, painting after them, close the lines before anyone can take them back. Each row then shows the round trip it was ordered by, such as **180 ms**. Painters whose browser hasn't measured one in the last few minutes go last. The closing leg, anchor guards and reserves keep their places, and you can still move anyone by hand. After a lock-in, it cuts the wall again like any move, so painters draft their new legs. An event server on an older Caelestis ignores it.

The host starts with the closing leg. Before the countdown, open the actions on someone else's row and choose **Give closing leg** to swap roles. Their row now says **Closes wall**, and you stay host. Use **Cancel proposed shape** to discard the wall and choose another without closing the lobby.

The same actions hold **Make host**, to hand the lobby to another painter, **Move to watching**, unless they're the last painter left, and **Kick**. A kicked painter can join again. Moving or kicking someone works like them leaving: before a lock-in the wall is cut again, and after one their leg stays empty until you fill it or lock in again. During the countdown, nobody with a slot can be moved or kicked until the wall is closed.

After a lock-in, painters who join wait for the next one. To give one of them a place without cutting the wall again, choose **Switch with** in that place's actions, an empty place's too. They take its leg, turn and closing leg, if it has one, and draft it from the start; whoever held it waits instead. Everyone else keeps their leg and **Ready**. Switch back to undo it. Switching stops when the countdown starts. An event server on an older Caelestis ignores **Switch with** and **Take host**.

## Draft your line and paint at zero

1. Choose **Show my line** on your row. Open the event's **Paint** panel. If your leg doesn't touch your territory, follow the caterpillar guide: draft a short chain from your territory, adding at the front and removing at the back until you reach your line. To remove pixels, tap **Erase** beside **Cancel** and **Paint**, or press Wplace's eraser key, `E`. Tap it again to go back to drafting.
2. Draft the highlighted pixels, but don't submit yet. You can also draft other legs, and teammates can draft yours; whoever drafts a pixel paints it at their own slot. Each row counts its leg's pixels drafted by anyone with a slot, **and** pixels your team already holds. Each end of the wall starts inside your territory, 3 pixels deep unless the host set another **Anchor inset**, so if an enemy cuts the border there, the painter at that end drafts those pixels back first. When every pixel of the wall is drafted, the host can choose **Start countdown**. Guard zones don't hold up the start, and reserves' drafts don't count, because reserves have no slot. A host on an older Caelestis still sees **Start countdown** wait for each painter to draft their own leg.
3. Choose **Ready** when you're set, so nobody has to say it in chat. Your row says **Ready** for everyone. Ready clears whenever the legs change: a new lock-in, a cancelled shape, or a new paint order. It also clears when another tab or a reconnect takes over your place, along with what that place had drafted; the new tab reports its own draft.
4. Listen for the opening beep, then the ticks at 5, 3, 2 and 1 seconds before **your** slot when time allows. Click **Paint** yourself at the final tone, when your timer reaches zero.
5. If Wplace refuses your pixels, for example because the previous step hasn't landed yet, your draft stays. Click **Paint** again to submit it.

If you're an anchor guard, draft your marked zone and paint at the first step. After the wall's last slot, watch for **Anchor cut** and the three-tone alarm. Repaint your line to restore the connection.

On the arena, `B` opens **Paint** and `Shift+B` opens **Swap shade**. Pressing the same shortcut again submits that panel only if **Paint key commits drafts** is on.

## Capture again or leave

After **Capture finished**, the host can choose **Plan next shape** to keep the same lobby, settings and remaining members for another wall. Choose **Leave** before the countdown or after it finishes; a watcher can leave at any time. **Close lobby** ends the lobby for everyone.
