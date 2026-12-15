---
title: Let your group reach it
order: 6
---

<!-- story: As a self-hoster, I want to give my server a public HTTPS address, so that my group can connect from their own devices. -->
<!-- findings: F-RD1, N71, A57, A69 -->

## What you need

For remote access, you also need an HTTPS address. Put a reverse proxy in front of the frontend, enable WebSocket forwarding, and set `ORIGIN` to its public URL.

The frontend is available to anyone who can reach its URL. Its backend read token is a server credential, not a visitor login. Restrict access at your proxy if the dashboard should be private.

For a private dashboard, restrict access to the frontend with your own access-control layer.

## Invite links need the public address

An invite link carries the address you connected with, so an invite made on `http://localhost:3000` only works on this machine. Before you invite painters, give the server an HTTPS address (see [What you need](#what-you-need)), connect with that address, and create their **Report** tokens and invite links there. See [Authentication and tokens](Invite-painters).

## Test a stack over HTTPS

For a temporary public test address, include `deploy/compose/cloudflared.yaml` in the file list before starting the stack. Read the URL with `docker compose logs cloudflared`. Set `ORIGIN` to that URL in `.env`, then recreate the frontend with `docker compose up -d --force-recreate --pull never frontend`. Anyone with the address can reach the dashboard while the tunnel runs.
