---
title: Territory event capture lobbies for Wplace teams
draft: true
description: Caelestis capture lobbies cut a team's wall into legs and count each painter down to their slot in Wplace's Territory event. You press Paint yourself.
---

Caelestis's capture lobbies let a Wplace team close a wall together in a Territory event. A host plans a wall or draws one, and Caelestis cuts it into legs of up to 60 pixels. Every painter drafts their leg, then the lobby counts down to each painter's slot. At zero, the painter presses Paint. Caelestis never clicks Paint for anyone.

Capture lobbies were built for Wplace's November 2026 Territory Weekend, which ran in a separate arena beside the world map ([Wplace modding guide](https://github.com/mia-cx/Caelestis/blob/main/apps/docs/wplace/modding/index.md#build-for-more-than-one-wplace-mode)). Caelestis shows them only during that event, which closed on 30 November 2026 at 16:00 UTC, so the lobby list doesn't appear today.

[CHECK] Whether capture lobbies return for Wplace's next Territory event.

## How a capture runs

1. Someone in the group runs an [event server](/docs/run-a-server/event-servers/) and shares an invite link. Painters [connect to it](/docs/start-here/connect-to-a-server/) in the browser where they play.
2. A host opens a lobby, picks a wall from the proposals or draws one, and chooses **Lock in**. Each wall painter gets a leg.
3. Painters draft their legs in the event's Paint panel without submitting. Each leg shows a counter, so the host sees what's still missing.
4. Once every wall pixel is drafted, the host chooses **Start countdown**. Each painter hears ticks at 5, 3, 2 and 1 seconds before their own slot and presses Paint at zero.
5. After the last slot, the lobby reads Wplace's map and reports **Wall not closed**, **Wall closed** or **Captured**. When a wall isn't closed, each row shows how much of its leg is painted.

![A locked capture lobby: three painters with a pixel counter on each leg, Ready, Cancel proposed shape and Start countdown.](images/territory/locked.webp)

Legs say who should draft what, but they don't stop anyone with a slot from helping a teammate. Each painter submits only the pixels they drafted, at their own slot. If Wplace refuses the pixels, the draft stays, and the painter presses Paint again once the step before has landed.

## Plan for Max capture, Balanced or Safe

As the host moves the map along the team's border, the lobby proposes walls and shows each one's **gains** (territory enclosed) beside its **paints** (wall pixels). The plan setting decides what the proposals aim for:

- **Max capture** goes for the most ground.
- **Balanced**, the default, proposes a smaller claim that's harder to take back.
- **Safe** adds pillars that tie the far side of the wall back to your territory, so a single cut opens only one section. Caelestis offers a Safe wall only when the worst single cut still keeps a quarter of the claim.

![The Plan control with Max capture, Balanced and Safe, and Safe selected.](images/territory/plan-safe.webp)

The host can lock in any wall, however few painters the lobby holds. The part the legs don't cover is anyone's to draft, and **Start countdown** waits until every pixel is drafted.

## Anchors and guards

Each end of a wall reaches into your own territory: 3 pixels by default, anywhere from 0 to 10 with **Anchor inset**. If an enemy cuts the border at an end, those pixels give the end painter a route to repaint the connection. They come out of the wall's pixel budget, so a deeper inset leaves less for open ground.

Up to half a lobby can guard the anchors. One guard covers both ends, and more guards alternate between them. Guards paint at the first step. After the last slot, an **Anchor cut** warning and a three-tone alarm tell them where to repair.

## Draw your own wall, or a spur

When the proposals don't fit the move, the host chooses **Draw a wall** and draws out from your territory with the claim tools. The wall can come back to your territory, or stop at the canvas edge or another team's border. Caelestis fills a pencil stroke's diagonal steps, applies the anchor inset and assigns guard zones. A drawn wall can run to 8,192 pixels.

A wall that touches your territory at one end only is a spur. It's painted outward from that end one leg per step, so it takes longer than a closed wall, which is painted from both ends at once. A spur spends one inset instead of two, and every guard holds its one end.

For a move the planner doesn't make, such as a slide, the host can skip the wall and choose **Start without a shape**. Painters whose drafts touch your territory go first, painters whose drafts touch theirs go next, and so on.

## Host settings

- **Painters** sizes proposals for 1 to 64 painters. It doesn't cap who can join.
- **Anchor guards** sets how many members guard, up to half the lobby.
- **Legs**: **Even** splits the wall among everyone who isn't guarding. **Reserve** gives legs to the fewest painters needed and keeps the rest without a slot.
- **Stagger** leaves 100 to 2,000 ms between steps. Painters working from opposite ends can share a step.
- **Countdown** runs 3 to 30 seconds before the first slot.
- **Wait for Ready** is off by default. When on, the countdown also waits for every painter and guard with a slot to choose **Ready**.

**Order by latency** puts the painter with the slowest connection to Wplace first. Hosts can still reorder by hand, give someone the closing leg, hand over the lobby, or switch a late joiner into a place without moving anyone else's leg.

## Private lobbies and watching

A private lobby is hidden from the lobby list. Teammates join with its six-letter code, and only its members see each other's viewports and drafts on the map. The host can choose **New code** to shut out anyone holding the old one. In a public lobby, members stay visible to everyone on the event server.

To follow a capture without taking a leg, choose **Watch**. Watchers can come and go during a countdown, and nobody waits for them.

## Event servers

Capture lobbies run on an event server, a Caelestis server with event mode on, separate from caelest.is. Your group [runs its own](/docs/run-a-server/event-servers/) and invites painters with a report token. One token works across teams: each painter joins the team Wplace reports for them, and their lobby list shows only their team's lobbies. A team can open any number of lobbies.

If you're connected to several event servers, Caelestis lists lobbies from all of them and counts you down to one slot at a time.

For moderation, an event server records which Wplace accounts connect from which browser and network, so administrators can spot one person playing on several accounts. It stores a keyed hash of each IP address, never the address itself, and deletes records 30 days after their last connection.

## Why you press Paint yourself

A countdown that clicked Paint at the exact slot would be an unfair edge, so Caelestis only tells you when. The [Wplace modding guide](https://github.com/mia-cx/Caelestis/blob/main/apps/docs/wplace/modding/index.md#ground-rules) also notes that a mod that paints for the player breaks Wplace's rules and gets its users flagged. Read [whether Caelestis is safe to use](/safe/).

## Get Caelestis

- [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/)
- [The userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js), for Safari through the Userscripts app and other browsers with a userscript manager

Then follow the [install guide](/docs/start-here/install/) and the [capture lobby guide](/docs/use-caelestis/territory-event-capture-lobbies/).
