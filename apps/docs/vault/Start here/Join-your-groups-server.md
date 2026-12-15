---
title: Join your group's server
order: 4
aliases:
  - start-here/connect-to-a-server
---

<!-- story: As a group member, I want to connect to my group's server, so that I see our shared templates and the group sees my work. -->
<!-- findings: F-CS2, F-CS3, F-CS4, F-CS5, N16, N17, A11, A12, A13 -->

Open your group's private invite link in a browser with Caelestis installed. The link opens Wplace and connects using the included token. A message confirms **Connected to** the server's name. Keep the link to yourself, because anyone who opens it connects with your token. If the owner gives you the address and token separately, enter them below.

If no message appears, Caelestis did not run on the page the link opened:

- Apps such as Discord, especially on phones, can open links in their own built-in browser, which has no Caelestis. Copy the link and paste it into the address bar of the browser where you installed Caelestis.
- A link opened before you installed Caelestis does nothing. [Install Caelestis](Install), then open the link again.

## 1. Open Servers

Open the Caelestis panel in Wplace. Choose **Settings** at the foot of the panel rail, then **Servers**.

## 2. Add the address

Enter the server address and click **Add**. Use the address your server owner gave you.

For a normal site address, Caelestis adds `/backend` automatically. If the address already ends in a path, such as `/backend`, enter it as given.

![The example server address and Add button outlined together.](images/settings/connection-add-address.png)

## 3. Open the server's page

The server appears in the list below the address field. A **token** badge means the server needs an access token. Click the server's name to open its page.

![The server in the list with its token badge.](images/settings/connection-expand-server.png)

## 4. Enter your token

Paste the token into **Access token** and click **Connect**. If the server permits anonymous reading, it may connect without this step.

![A masked example token and the Connect button.](images/settings/connection-enter-token.png)

If you can see templates but other painters can't see you, your token is read-only. Ask the owner for a **Report** token.

To get back to your templates, click **Settings** on the panel rail again, or use the back button in the header until you reach them. The server's templates appear under its name.

![Connected servers listed under the address field, each with its backend version.](images/settings/server-connection.png)

## Change or remove a connection

To replace a token, open **Settings → Servers**, click the server's name, paste the new token and click **Update**.

**Disconnect** on the same page removes the connection from this browser. It does not remove the server's templates or other people's access.

If the connection fails, see [Troubleshooting](Troubleshooting#a-server-will-not-connect). Server owners can create tokens through [Authentication and tokens](Invite-painters#create-a-token).
