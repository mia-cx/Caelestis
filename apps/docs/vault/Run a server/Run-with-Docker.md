---
title: Run with Docker
order: 2
---

Run a Caelestis server on one machine with Docker. At the end, the dashboard opens at `http://localhost:3000` on that machine, ready for you to [set up for your group](Set-up-your-server-for-a-group).

This guide uses the default stack: SQLite for records, and Docker volumes for artwork and tile history. For PostgreSQL or S3 storage, see [Docker Compose stacks](Docker-Compose-stacks) before step 3.

## Requirements

Install Git and [Docker with the Compose plugin](https://docs.docker.com/compose/install/). On macOS or Windows, start Docker Desktop first. On Windows, run every command in this guide in Git Bash, which comes with [Git for Windows](https://git-scm.com/download/win) and includes the `openssl` command step 2 uses.

Check that both work:

~~~sh
git --version
docker compose version
~~~

## 1. Download Caelestis

~~~sh
git clone https://github.com/mia-cx/Caelestis.git
cd Caelestis
cp .env.example .env
~~~

The repository holds the Compose files and an example settings file. Docker downloads the server itself as published images in step 3, so you don't build anything. Run every later command from this `Caelestis` folder.

## 2. Configure the server

Create two private tokens, one per line of output:

~~~sh
openssl rand -hex 32
openssl rand -hex 32
~~~

Open `.env` in a text editor and fill in these lines:

| Setting | What to enter |
| --- | --- |
| `ADMIN_TOKEN` | The first token. You paste it into Caelestis on Wplace to manage the server. |
| `CAELESTIS_READ_TOKEN` | The second token. The dashboard uses it to read from the backend. |
| `SERVER_NAME` | The name painters see, such as your group's name. |
| `SEASON` | Leave it at `0`, the canvas [season](Glossary#season) Wplace runs today. Change it only if Wplace starts a new season. |

Keep the two tokens different, and keep `.env` private. Anyone with `ADMIN_TOKEN` controls the server.

## 3. Start the server

~~~sh
docker compose up -d --wait
docker compose ps
~~~

Both `backend` and `frontend` should show **healthy**. If either doesn't, read its log and see [Server troubleshooting](Server-troubleshooting):

~~~sh
docker compose logs --tail=100 backend frontend
~~~

On first start, the backend registers `CAELESTIS_READ_TOKEN` as a read-only token. The dashboard never receives your administrator token.

## 4. Open the dashboard

Open [http://localhost:3000](http://localhost:3000) on the same machine. A new server shows **No templates yet**.

<!-- capture: The dashboard of a brand-new Docker server at http://localhost:3000, showing No templates yet and the current header with Install Caelestis. Desktop width, cropped to the header and the empty state. -->

Next, [set up your server for a group](Set-up-your-server-for-a-group): connect as administrator, [add a first template](Share-and-publish-artwork#share-a-template-with-your-group) and invite painters. The address `localhost` works only on this machine, so painters on other devices also need the server to [have an HTTPS address](Let-your-group-reach-it).

## Ports and volumes

| Setting | Default |
| --- | --- |
| Host address | `127.0.0.1`, reachable only from this machine. Set by `CAELESTIS_BIND_ADDRESS` in `.env`. |
| Host port | `3000`. Set by `CAELESTIS_HTTP_PORT` in `.env`. |
| `data` volume | The SQLite database and other backend state, mounted at `/data`. |
| `objects` volume | Artwork and tile history, mounted at `/objects` in both containers. |

The containers run as user and group ID `1000`. If you replace a named volume with a folder on the host, make that folder writable by ID `1000`.

## Stop the server

~~~sh
docker compose down
~~~

Your data stays in the volumes, and `docker compose up -d --wait` starts the server again. Never add `--volumes` to `down` unless you mean to delete the server's data.

To update, follow [Update safely](Update-safely). It backs up the server before anything changes.
