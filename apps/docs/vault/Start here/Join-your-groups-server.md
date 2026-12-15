---
title: Join your group's server
order: 4
aliases:
  - start-here/connect-to-a-server
---

Connect Caelestis to your group's server, so the group's templates appear in your panel under the server's name. Your group lead gives you either an [invite link](Glossary#invite-link), or a server address and an [access token](Glossary#access-token). Leads make both as [Invite painters](Invite-painters#invite-a-painter) shows.

## I have an invite link

1. Open the link in the browser where you [installed Caelestis](Install). The link opens Wplace and connects for you.
2. A message confirms **Connected to** and the server's name.
3. Click the moon. The server's templates appear in the panel under its name.

Keep the link private: it contains a token, so anyone who opens it gets that token's permissions on the server.

If no message appears, Caelestis didn't see the link:

- Apps such as Discord, especially on phones, open links in their own built-in browser, which has no Caelestis. Copy the link and paste it into the address bar of the browser where you installed Caelestis.
- A link opened before you installed Caelestis does nothing. Open it again now.
- A link cut short when it was copied doesn't work either. Caelestis says **That invite link isn't valid.** Ask your lead for a fresh link.

## I have an address and a token

1. Open the Caelestis panel. Click **Settings** at the foot of the [rail](Glossary#rail), the column of buttons along the panel's edge. Choose **Servers**.

   ![The Caelestis panel with Settings outlined at the foot of the rail.](images/servers/join-open-settings.png) ![The Settings list with Servers outlined.](images/servers/join-settings-servers.png)

2. Paste the server address into the field at the top, exactly as your lead gave it, and click **Add**.

   ![The Servers page with https://templates.example.org in the address field and Add outlined.](images/servers/join-add-address.png)

3. The server appears in the list below. A **token** badge means it needs your access token. Click the server's name to open its page.

   ![The Servers page listing Moonlit Pixels with its version, a token badge and a chevron.](images/servers/join-server-listed.png)

4. Paste your token into the **Access token** field and click **Connect**. The line below says **Your token can change this server.** for an **Admin** token, or **Your token can read this server.** for both **Read** and **Report** tokens. Some servers let anyone read them; those connect at step 2 without a token.

   ![The Moonlit Pixels server page with a masked token in the Access token field and Connect outlined.](images/servers/join-connect.png)

5. To get back to your templates, click **Settings** on the rail again. The server's templates appear under its name.

## Find your group's templates

The server's row works like a folder. Expand it and its folders, turn on the eye of a template you want to see, and use **Fly to** to go to it on the map.

Under the server's row, a short line says what's going on when there are no templates to show:

| Line | What to do |
| --- | --- |
| **Loading folders…** | Wait a moment. |
| **Retry**, with an error | Choose **Retry**. If it keeps failing, see [Troubleshooting](Troubleshooting#a-server-will-not-connect). |
| **No matches.** | Clear **Search templates** or the filters. |
| **No templates published yet.** | Your lead hasn't [published](Glossary#publish) any yet: members only see published templates. Ask your lead. |

If you can see templates but other painters can't see you, check these in order:

1. **Share where I am** is on in **Settings → Privacy and sharing**.
2. Your Wplace tab is in front. A hidden tab stops sharing where you are.
3. The server's row in **Settings → Servers** has no **offline** badge.
4. Your token is **Report** or **Admin**. The status line reads the same for **Read** and **Report** tokens, so ask your lead which one you have. A **Read** token only views.

[Troubleshooting](Troubleshooting#painters-or-claims-are-missing) has the full list of checks.

## Change or remove a connection

To use a new token, open **Settings → Servers**, click the server's name, paste the new token and click **Update**.

**Disconnect** on the same page removes the server from this browser. The server and its templates stay as they are for everyone else.

If the server won't connect, see [Troubleshooting](Troubleshooting#a-server-will-not-connect).
