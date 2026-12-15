---
title: Invite painters
order: 2
aliases:
  - run-a-server/authentication-and-tokens
---

<!-- story: As a group lead, I want to give each painter their own invite and take it back when needed, so that only the people I choose can join. -->
<!-- findings: F-AT1, F-AT2, F-CF3, N66, N67, N68, A59 -->

Create separate credentials for painters, dashboard readers and administrators. Each token grants access to one server.

## Token scopes

| Scope | Allows |
| --- | --- |
| **Read** | Published templates, progress, and other read-only server data. |
| **Report** | Read access, painting and tile reports, presence, favourites, and the painter's own claims. |
| **Admin** | Report access, template administration, unpublished data, and token management. |

Use **Report** for painters. Use **Read** for the dashboard's backend connection. Use **Admin** only for people who manage the server.

## Create a token

1. [Connect Caelestis](Join-your-groups-server) with your administrator token.
2. Open **Settings → Servers** and click the server's name. **Access tokens** is on its page.
3. Enter a label for the person or service, choose a scope and click **Create**.

![Dashboard entered as the token label, with Read selected and Create visible.](images/settings/create-read-token.png)

![The Access tokens list for a server, with each token's label, scope and creation date, and the form for a new token.](images/settings/access-tokens.png)

In **Access token created**, choose **Copy token** or **Copy invite link** before closing the dialog. Send the value privately. Opening the invite connects Caelestis to the server on Wplace. For the dashboard's backend credential, copy the token itself.

![Access token created for Madeline, with masked token and invite link values beside Copy token and Copy invite link.](images/settings/token-created.png)

## Connect painters

Create a **Report** token for each painter through [Access tokens](#create-a-token). Choose **Copy invite link** and send it to them privately. The link carries the backend address and their token.

They can then follow [Connect to a server](Join-your-groups-server). Keep the administrator token for administration, not everyday painting.

## Revoke a token

In **Access tokens**, find the token by its label. Use the delete button beside its label, then confirm **Delete**. The token stops granting access. Existing historical reports remain part of the server's records.

![The delete control beside a token, outlined in orange.](images/settings/revoke-token.png)

If you lose a token's value, revoke it and create a replacement.

Keep tokens out of Git, screenshots, and logs. Report a suspected leak through the [security policy](https://github.com/mia-cx/Caelestis/security/policy).
