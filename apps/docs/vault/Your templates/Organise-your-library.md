---
title: Organise your library
order: 2
aliases:
  - use-caelestis/templates
---

Group, find, show and move your templates, so the one you're working on is always at hand. Everything here happens in the template list of the Caelestis panel.

## Use a row's buttons and menu

Each row in the list has an eye that shows or hides it on the map. With a mouse, hover a row to see its other buttons:

- A template row has **Fly to**, which centres the map on it, and **Expand progress**, which opens its progress below the row.
- **Local**, a server and each folder have **New template**, which offers **Import template** and **Capture from canvas**, and **New folder**. On a server and its folders, these need an **Admin** token.
- Every row has a **⋮** button that opens its menu, with everything else you can do to it.

You can also right-click a row to open its menu. On a touchscreen, row buttons stay hidden: press and hold a row for its menu. In a menu, the arrow keys and Enter work too.

<!-- capture: the panel with a folder row and a template row under it, the pointer over the template row so Fly to, Expand progress and the ⋮ button show; the ⋮ button outlined. -->

## Group templates into folders

1. On **Local** or a folder, click **New folder**, and name it.
2. Drag templates and folders onto it.

Dragging between places does more than file a template:

| You drag | Into | What happens |
| --- | --- | --- |
| A template or folder | Another folder in the same place | It moves there. |
| A **Local** template | A server folder | It uploads a copy to the server. Your **Local** copy stays. |
| A server template | Another server | After you confirm, it uploads to the new server and is removed from the old one. |
| A server template | **Local** | After you confirm, it's copied into this browser and removed from the server, so the group stops seeing it. |
| A folder | **Local**, a server, or a folder in either, in a different place | After you confirm, everything in it is copied there and then removed from where it was. A **Local** folder leaves **Local**. A server folder disappears for the group. |

Changing a server needs an administrator token for it.

To delete a template or folder you can edit, choose **Delete** in its menu. In its confirmation, Enter confirms and Escape cancels. **Local** and server rows can't be deleted.

## Choose which template is on top

Where two shown templates overlap, only one counts on each pixel: the one lower in the list. Only that template draws there, shows mistakes there and counts those pixels toward its progress. Hide it, and the template beneath counts again.

To put a template on top, drag it below the other one with the list in **Custom order**. The stacking follows **Custom order** even while you sort the list another way.

A server template on the world map keeps the progress the server counts, whichever template is on top. The overlap only changes what draws on your screen.

<!-- capture: Three crops at the same map patch and panel, current pixel UI, Local demo templates. First, two overlapping templates on the map. Second, their two rows in the list with the sort set to Custom order. Third, the same patch after dragging the other template below, so it now draws on top. -->


## Tag templates

Tags group templates across folders, for example by artist or by priority.

1. On **Local** or a server, open the menu and choose **Manage tags** to create the tags you want.
2. On a folder or template, choose **Edit tags** to apply them.

## Find a template

Type in **Search templates** at the top of the list to search by name.

The filter button beside it narrows the list:

| Filter | Shows |
| --- | --- |
| Tags | Templates with the tags you pick. |
| **Source** | **Local** templates, or templates from a **Server**. |
| **Visibility** | Templates shown on the map, or hidden ones. |
| **Claims** | Templates you favourited (**My claims**), ones any painter favourited (**Claimed**), or ones nobody has (**Unclaimed**). See [See other painters and claim areas](See-other-painters-and-claim-areas). |
| **Lifecycle** | Server templates that are **Active**, **Finished**, or **Timelapse frozen**. |
| **Alarms** | Server templates losing pixels (**Regression**), under ongoing attack (**Sustained griefing**), or with **No active alarm**. |

**Lifecycle** and **Alarms** appear once you're connected to a server.

The sort button orders the list by **Custom order**, **Recent**, **Name**, **Progress**, **Size** or **Most mismatched**. Choose the same sort again to reverse it. To find unfinished work, sort by **Progress** and reverse it so the least complete comes first, or sort by **Most mismatched** to find templates with the most wrong paint.

<!-- capture: the filter menu open with every group visible, including Lifecycle and Alarms, while connected to a demonstration server. -->

## Show only what you're painting

- Click a row's eye to show or hide it. Hiding a folder hides everything in it.
- To focus on one template or folder, open its menu and choose **Show only this**. It's shown, and the other rows in the same folder are hidden.

Caelestis won't move or change a hidden template. Show it first.

## Give the list more room

- **Pop out menu** in the panel's header takes the panel out of the sidebar. **Return to sidebar** puts it back.
- With the panel popped out, **Preview grid view** beside the search field shows templates as cards with their previews. A card's progress button opens its progress beside the preview. **Tree view** returns to the list.

## Move or update a Local template on the map

Open the template's menu:

| Action | What it does |
| --- | --- |
| **Fly to** | Centres the map on the template. |
| **Move** | Lets you drag the template to a new place on the map. Confirm the placement to keep it. |
| **Use canvas artwork** | Replaces the template with what is painted on the map now, for example after the group agreed on a change. |
| **Update an area** | The same, for a part you select. |

<!-- capture: a template during Move, with its outline on the map and the confirm and cancel controls beside it. -->

To change a template on a server, see [Share and publish artwork](Share-and-publish-artwork).
