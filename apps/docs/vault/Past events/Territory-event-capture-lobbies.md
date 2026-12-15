---
title: Territory event capture lobbies
aliases:
  - use-caelestis/territory-event-capture-lobbies
---

<!-- story: As a group member, I want to read how Territory Weekend capture lobbies worked, so that I can join one if the event returns. -->
<!-- findings: F-TV2, N55, N56, A50, A51 -->

> [!NOTE]
> This page describes Wplace's Territory Weekend, which ran from 27 November 2026 at 16:00 UTC to 30 November 2026 at 16:00 UTC. The capture lobbies only appear while that event runs, so you can't use them today. The page stays here in case the features return for a later event.

A capture lobby lets a team close a wall in one timed sequence during Wplace’s Territory Weekend. Each painter drafts a section (a *leg*), then submits it at their own slot.

## Join or watch

1. Join a team in Wplace. In the browser where you play, [connect to your group’s event server](Join-your-groups-server) with a **Report** token.
2. Move the map over the event arena. **Capture lobbies** appears at the top left while the event is live. The list shows your team’s lobbies, largest first. If you have several event servers, look under the server’s name.

   ![Finch’s one-painter lobby with Watch and Join beside it.](images/capture/lobby-list.png)

3. Choose **Join** to paint before the countdown starts. To follow the wall without a leg or slot, choose **Watch**. Watchers can enter or leave during a countdown; nobody waits for their draft or readiness.

   ![Robin under Watching, outside the numbered paint order, with Join on their own row.](images/capture/watching.png)

Before the countdown you can choose **Join** on your watcher row or the eye (**Watch**) on your painter row. To change lobbies, **Leave** and pick another from the list. You can be in one at a time. Other painters’ drafts have dark diagonal stripes; solid team colour is territory already held.

## Private lobbies

A private lobby is hidden from the lobby list. Only the people in it see it, and only they see each other's viewports and drafts on the map.

1. Choose **New private lobby** under the event server. The card shows the lobby's six-letter code; choose **Copy** to share it.
2. Teammates type the code under **New lobby** and choose **Join**. Capitals and spaces don't matter.
3. To shut out everyone who has the old code, the host chooses **New code**. People already in the lobby stay.

An event server older than backend 1.11 offers no private lobbies.

## Host and choose a wall

1. Choose **New lobby** under the event server you want. Your row now says **Host**. The host controls this lobby. If they leave, the longest-standing member takes over.

   ![Capture lobbies with None open and the New lobby button.](images/capture/lobby-empty.png)

2. Centre the map just outside your team’s border. Compare **Gains** (territory enclosed) with **paints** (wall pixels). Proposals change as you move. **Needs 2 more painters**, for example, means the legs can't cover the whole wall yet. You can still lock it in: the middle the legs leave is anyone's to draft, and **Start countdown** waits until every pixel is drafted.

   ![A one-painter lobby with its host and a wall proposal that needs two more painters.](images/capture/host-plan-small.png)

3. Expand **Settings**. Choose **Max capture** for the most ground, **Balanced** (the default) for a smaller claim that’s harder to take back, or **Safe** for a wall with pillars. Pillars connect the far side back to your territory so a single cut opens one section. Safe proposals keep at least a quarter of the claim after the worst single cut. **Plan** changes only the proposals you see.

   ![Safe selected in the three-way Plan control.](images/capture/plan-safe.png)

4. Set **Anchor inset** for a contested border. At **0 px** the ends stop at the border; **3 px** (the default) places each end three pixels inside your territory. Use the plus button to go deeper, up to **10 px**. Those pixels give the end painters a route to repair if the enemy cuts the border. They use some of the wall budget, leaving less for open ground. Changing the inset after lock-in unlocks the wall.

   ![Anchor inset increased to 4 px between its minus and plus controls.](images/capture/anchor-inset.png)

5. Adjust the remaining settings for this lobby. Your browser remembers them for the next one you open.

   ![All host settings expanded, with the painter, guard, leg and timing controls visible.](images/capture/host-settings.png)

   | Control | Effect |
   | --- | --- |
   | **Painters** | Size proposals for 1–64 painters. This doesn’t cap membership. Above 16, painters on Caelestis 1.9.1 or older can’t see the lobby. |
   | **Anchor guards** | Up to half the members, rounded down. One guard covers both ends; additional guards alternate ends with separate zones. On a drawn wall that touches your territory at one end, every guard holds that end. |
   | **Legs** | **Even** splits the wall among all non-guards. **Reserve** assigns the fewest painters needed and leaves the rest without a leg or slot. |
   | **Stagger** | Leave 100–2,000 ms between steps. Painters working from opposite ends can share a step. |
   | **Countdown** | Allow 3–30 seconds before the first slot. |
   | **Wait for Ready** | Off by default. Turn it on to require **Ready** from painters and guards with a slot. **No Ready button** means that painter’s client cannot report readiness and won’t hold up the start. |

6. Choose **Lock in** beside a proposal. Each wall painter gets a leg of at most 60 pixels. The lobby's bar shows the proposal's **gains** from then on, through the countdown and after it. To discard it without ending the lobby, choose **Cancel proposed shape**.

   ![Locked wall with a pixel counter on each leg, Ready, Cancel proposed shape and Start countdown.](images/capture/locked.png)

### Draw your own wall

1. Choose **Draw a wall** beneath the proposals.

   ![The proposal’s gain and cost, Lock in and Draw a wall.](images/capture/proposals.png)

2. Use the claim tools to draw out from your territory into open ground. The wall can come back to your territory or stop short of it, at the canvas edge or another team’s border. Caelestis fills a pencil stroke’s diagonal steps, applies **Anchor inset** to each end that touches your territory and assigns guard zones.

   ![A U-shaped wall reaches three cells into held territory at both ends.](images/capture/draw-wall.svg)
   *Illustration: both ends connect to your territory.*

3. Choose **Use wall** in the editor. Your wall appears first in the proposals. Use **Redraw** to edit it or **Lock in** when its numbers are ready.

   ![The wall editor’s toolbar ends with Cancel and Use wall.](images/capture/wall-editor.png)

**Planning…** means the numbers are being recalculated. A custom wall must enclose ground, fit within 8,192 pixels (960 on an event server older than backend 1.9) and stay in a small enough area. If a pixel won’t touch your territory when its turn comes, reconnect the wall rather than adding more painters.

A wall that comes back to your territory is painted from both ends at once, in pairs. One that touches your territory at one end only is painted out from that end, one leg per step, so it takes longer, and it spends one inset rather than two. A wall that touches your territory nowhere reads **Doesn’t touch your territory** and can’t be locked in. A one-ended wall needs an event server on this version of Caelestis or later; an older one ignores its **Lock in**.

**Remove wall** drops your drawn wall altogether, in the editor or on its row in the proposals. Once it is locked in, choose **Cancel proposed shape** first, then **Remove wall** on its row. To remove only part of it, use the editor’s **Eraser**.

### Start without a shape

For a move the planner doesn’t make, such as a slide, skip the wall and time what everyone drafted.

1. Everyone drafts their pixels in the event’s **Paint** panel.
2. The host chooses **Start without a shape** beneath the proposals.

Caelestis puts painters in steps by how far their drafts are from your territory. Painters whose drafts touch it go first. Painters whose drafts touch those go next, and so on. Painters whose drafts reach neither, and painters who drafted nothing, go last. Only the part of a draft that joins up counts toward the next step. Nobody guards.

The host’s map has to show everyone’s drafts. If it can’t, the card says whose drafts are missing. Painters on an older Caelestis move to watching on the first press, whether or not their drafts showed; press **Start without a shape** again to start.

## Order painters and switch places

1. Before countdown, choose **Order by latency** beneath the paint order. It appears when at least two eligible painters can move. It puts the slowest measured connection to **Wplace** first, then unmeasured painters. The closer, guards and reserves keep their places. Each measured row now shows the round trip used. You can still use the row arrows. Reordering a locked wall cuts new legs, so check them before drafting.

   ![After ordering, Wren has 82 ms, Robin 4 ms, and Finch keeps the closing leg despite a higher latency.](images/capture/order-after.png)

2. Open the actions menu on a painter’s row. The host starts with the closing leg. **Give closing leg** swaps the closing role without transferring the lobby. To get it back, choose **Give closing leg** in the menu on your own row. **Make host** hands over control. **Move to watching** removes the painter from the order; it’s unavailable for the last painter. **Kick** removes someone from the lobby, but they can join again. You can’t remove someone with a slot during the countdown.

   ![The painter’s menu offers Give closing leg, Make host, Move to watching and Kick.](images/capture/painter-actions.png)

3. After lock-in, new painters wait. Open the menu on an assigned or vacant place and choose **Switch with** the waiting painter. If several people are waiting, pick a name. The incoming painter takes the leg, slot and closing role, if any, and drafts it from the start. The previous painter waits instead. Everyone else keeps their leg and readiness. Switch back to undo it before the countdown.

   ![Switch with Lark at the top of an assigned painter’s actions.](images/capture/switch-with.png)

   ![After switching, Lark has the leg and Wren waits for the next lock-in.](images/capture/switch-result.png)

Administrators can run any lobby they enter, but the list still shows only their team’s lobbies. An administrator who joins as a painter can choose **Take host**. This is different from **Give closing leg**: it transfers control, not the closing slot.

![Administrator in another painter’s lobby with Take host beside Leave.](images/capture/admin-take-host.png)

## Draft and paint at your slot

1. Choose **Show my line** on your row, then open the event’s **Paint** panel. If your leg doesn’t touch your territory, draft a short chain toward it. Add to the front and erase from the back until you reach the leg. Tap the eraser icon (**Erase**) beside **Cancel** and **Paint**, then tap the pixels to remove. Tap **Erase** again to resume drafting. You don’t need a **Dangerous settings** switch. On a keyboard you can use Wplace’s eraser key (`E` by default). The button is hidden if the eraser is bound only to mouse buttons.

   ![Eraser icon beside the event panel’s Cancel and Paint controls.](images/capture/erase.svg)
   *Illustration: the eraser affects your draft, not pixels already painted.*

2. Draft the highlighted pixels without submitting. Each leg’s counter includes pixels already held by your team plus pixels drafted by anyone with a slot. Legs show who should draft what, but they don’t stop anyone else with a slot. You can help a teammate: you submit the pixels **you** drafted at **your** slot. Reserves have no slot, so their drafts don’t count. If an anchor gets cut, draft its inset pixels back first. Guards draft their marked zones; these zones don’t block the start. If someone leaves, their draft goes with them, so someone else drafts their leg.

   ![Three parts of a single leg: held ground, your draft and a teammate’s draft.](images/capture/draft-leg.svg)
   *Illustration: all three count toward the leg when the drafting painters have slots.*

3. Choose **Ready**. A change of legs or a reconnect that takes over a seat clears its readiness. Once the wall is covered, the host chooses **Start countdown**. With **Wait for Ready** on, each eligible painter must also be ready.

   To call it off, the host chooses **Cancel countdown** before the closing leg is painted. The lobby goes back to before the start: the wall, drafts and Ready stay, and the beeps stop. A countdown started without a shape goes back to no shape.

   ![Robin’s Ready state in a locked lobby; Start countdown remains disabled while the wall is incomplete.](images/capture/ready.png)

4. Listen for the opening beep and the ticks at 5, 3, 2 and 1 seconds before **your** slot when time allows. Click **Paint** yourself at zero. If Wplace refuses the pixels, your draft stays; click **Paint** again once the preceding step has landed.

   ![Ticks end at zero, when the painter clicks Paint.](images/capture/paint-slot.svg)
   *Illustration: the cue is for your slot, not necessarily the first slot.*

5. Guards paint at the first step. After the last slot, watch for **Anchor cut** and the three-tone alarm. Repair the line to restore the connection.

6. After the last slot, the card checks Wplace's map each time it refreshes:

   - **Wall not closed** counts the wall pixels your team doesn't hold. Each row shows how much of its leg is painted, so you can see whose is short. With every wall pixel yours, it reads **Your border has a gap between its ends**: an enemy cut the territory behind the wall, so the centre won't fill until you repair it.
   - **Wall closed** means every wall pixel is yours and Wplace hasn't filled the centre yet. It usually fills on the next refresh.
   - **Captured** means the wall and its centre are yours.

## Capture again or leave

After **Capture finished**, the host can choose **Plan next shape** to keep the group and settings. **Leave** exits just your place before or after the countdown; watchers can leave at any time. **Close lobby** ends it for everyone.
