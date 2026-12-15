---
title: Invite painters
order: 2
aliases:
  - run-a-server/authentication-and-tokens
---

Give each painter their own invite link, and take it back when you need to. An invite link opens Wplace and connects Caelestis to your server with a token, the password that tells the server what that person may do. You need an **Admin** token to make invites.

## Invite a painter

1. Open the Caelestis panel on Wplace, choose **Settings → Servers**, and click your server's name.
2. Under **Access tokens**, type who the invite is for in **Who is it for?**, such as their Wplace name.
3. Leave the scope on **Report** and click **Create**.
4. In **Access token created**, choose **Copy invite link** before you close it. You can't see the token again.
5. Send the link to that painter in a private message.

Keep each invite link between you and the painter it's for. The link holds a token, so anyone who opens it gets that token's permissions on your server. Their paint reports still use their own Wplace account. Never post it in a shared channel.

<!-- capture: Settings → Servers → a demonstration server's page as an administrator: the token field with Update, the Access tokens list with two tokens, and the new-token row with "Madeline" typed, Report selected and Create. Replaces images/settings/access-tokens.png and images/settings/create-read-token.png. -->

![Access token created for Madeline, with masked token and invite link values beside Copy token and Copy invite link.](images/settings/token-created.png)

When the painter opens the link in a browser with Caelestis, Caelestis connects to your server and shows **Connected to** with its name. [Join your group's server](Join-your-groups-server) is the page to send them if it doesn't work.

The link carries the server address you connected with. If you connected through `localhost` or another address only you can reach, the link won't work for anyone else. [Let your group reach it](Let-your-group-reach-it#invite-links-need-the-public-address) fixes that.

Keep your own **Admin** token for managing the server, not for everyday painting, and never send it to anyone.

## Token scopes

Each token works on one server. Pick the scope by what the person needs:

| Scope | For | Allows |
| --- | --- | --- |
| **Read** | Your dashboard, or someone who only watches | Published templates, progress and other read-only data. |
| **Report** | Painters | Everything **Read** allows, plus sending paints and tiles, seeing and being seen by other painters, favourites, and their own claims. |
| **Admin** | People who run the group | Everything **Report** allows, plus uploading and publishing templates, seeing unpublished ones, managing tokens, banning painters and seeing [linked accounts](Moderate-painters#find-linked-accounts). Bans never block an **Admin** token. |

## Create a token

Use the steps in [Invite a painter](#invite-a-painter) with another scope:

- For another administrator, choose **Admin** and send them the invite link.
- For your dashboard, choose **Read** and choose **Copy token**. The dashboard takes the token itself, not a link. [Set up your server for a group](Set-up-your-server-for-a-group#dashboard-read-token) explains where it goes.

## Revoke a token

To take back a painter's invite, revoke the token you made for it. The invite link stops working with it.

1. Open **Settings → Servers**, click your server, and find the token under **Access tokens** by its label.
2. Click the × beside it, then confirm **Delete**.

The token stops working at once. Paints it already reported stay in the server's records.

<!-- capture: The Access tokens list on a demonstration server's page, with the × beside one token and the Delete this token? confirmation open. Replaces images/settings/revoke-token.png. -->

The administrator token set when the server was installed has no ×. Change it on the server itself, as [Set up your server for a group](Set-up-your-server-for-a-group#bootstrap-administrator-token) explains.

## Replace a lost or leaked token

If a token's value is lost or got out, delete it and invite again with a new one. Anyone who used the old invite needs the new one, since several people may share a link.

For your dashboard's **Read** token, do it the other way round: create the new token, switch the dashboard to it, and delete the old one only once the dashboard loads. [Set up your server for a group](Set-up-your-server-for-a-group#dashboard-read-token) has the steps.

Keep tokens out of Git, screenshots and logs. Report a suspected leak through the [security policy](https://github.com/mia-cx/Caelestis/security/policy).
