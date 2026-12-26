---
title: Share and publish artwork
order: 1
---

Put a template on your group's server and publish it, so every member sees it on their map and can paint it. You need an **Admin** token for the server. If you run the server yourself, [Set up your server for a group](Set-up-your-server-for-a-group) covers getting one.

## Share a template with your group

1. [Connect to the server](Join-your-groups-server) with your **Admin** token.
2. Place the template in **Local** first, where it belongs on the map. [Your first template](Your-first-template) shows how.
3. Right-click the template under **Local** and choose **Copy to a server**.
4. Pick the server and folder, shown as `Server · Folder`, and choose **Copy**. You can also drag the row onto the server or one of its folders.
5. Wait for the copy dialog to close. If a message says the copy failed, the template is still in Local, so try again. A message confirming the copy appears only with **Action feedback** on in **Settings → Notifications**.
6. Find the template under the server. Its row is dimmed because it isn't published yet: only administrators see it.
7. Right-click it and choose **Publish**. Its row turns solid.
8. Send each member an invite, as [Invite painters](Invite-painters) explains.

![The administrator's panel with the dimmed, unpublished Canal houses and its menu open, Publish outlined.](images/templates/publish-admin.png) ![A member's panel for the same server after publishing, with Canal houses listed under Amsterdam.](images/templates/publish-member.png)

To publish a whole folder, right-click it and choose **Publish folder**. That publishes every template in it and in its subfolders. If some are already published, it publishes the rest.

You can also make a template straight on the server: right-click the server or a folder and choose **Import template**, **Create from image** or **Capture from canvas**. A template made there starts unpublished too. The exception is a server backup ZIP: its templates that were published when it was made are published again straight away. To review a backup first, see [Import a ZIP](Bring-templates-in#import-a-zip). After an import, **Kept in Local** lists templates that didn't upload. They stay in Local, so you can copy them later.

To check which artwork is published, open your group's [dashboard](Dashboard) in a private window. It shows only published artwork. To check what a painter gets, open an invite with a **Report** token in a second browser that has Caelestis. Show the template, choose **Fly to**, and open Wplace's paint drawer over it.

## What members see

A published template shows up under the server in each member's panel, in the same folders, and draws on their map. Members' panels update on their own when you publish, replace or move artwork.

Members see a folder only when it holds published artwork. Unpublished templates stay hidden from everyone without an **Admin** token.

## Manage shared artwork

Every action below is in the template's right-click menu, under the server.

### Replace the artwork

Pick the route that matches where the new version is:

- **From an image file:** choose **Replace from image**. The template studio opens with the original image and settings, if the server has them. A new image starts fitted inside the template's current size, and you can resize or crop it freely. Check its outline and size, choose **Replace template**, then confirm.
- **From a Local template:** place the new version in **Local** first, on the same map and where it belongs. Choose **Replace artwork**, pick the Local template and choose **Replace**. Any Local template on the same canvas works, whatever its size. Its position goes with it.

![Replace from image in the studio: the new image previewed in the Rainbow apple's footprint, with the Replace “Rainbow apple”? confirmation open.](images/templates/replace-from-image.png)

The server checks the new artwork against Wplace. The progress line can jump even if nobody paints. To recount earlier progress, the server uses saved map images where it has them and [Wplace Museum](World-timelapse) elsewhere.

If someone painted ahead of the update, the server checks the last 30 days of reported pixels again. A pixel that now matches earns credit for the original painter on the day they placed it. This includes pixels where the previous artwork was transparent. Earlier credit stays.

### Move it to another folder

Choose **Move to folder**, or drag the row to another folder on the same server. Its place on the map doesn't change.

### Move it on the map

Caelestis won't move a published template, so unpublish it first.

1. Choose **Unpublish**.
2. On the map, open the template's **⋮** menu, just outside its top-right corner, and choose **Move this overlay**.
3. Drag the template to its new place and choose **Apply template position**.
4. Check the position, then choose **Publish** again.

![The unpublished Rainbow apple on the map with its display menu open from the ⋮ button and Move this overlay outlined.](images/templates/move-overlay.png)

### Hide or delete it

**Unpublish** hides a template from members again. On a folder, **Unpublish folder** appears only when every template in it is published. A folder that mixes published and unpublished templates offers **Publish folder** instead, so publish the rest first, then unpublish the folder.

To delete a template, choose **Delete** in its menu in the panel. It works on a published template too, and everyone connected stops seeing it. Deleting a template also deletes its paint history and contribution totals. Deleting a folder does the same for every template inside. The template's **⋮** menu on the map only deletes an unpublished template.

To mark work finished, freeze its timelapse or import older history, see [Manage a template's history](Manage-a-templates-history).
