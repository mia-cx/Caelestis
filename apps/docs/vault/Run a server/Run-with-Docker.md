---
title: Run with Docker
---

Run the backend and dashboard on one machine. It uses SQLite for records and Docker volumes for artwork and tile history.

The commands below run the latest published images. The repository provides the Compose files and example settings, so you do not need a GitHub fork.

## Requirements

Install Git and [Docker with the Compose plugin](https://docs.docker.com/compose/install/). On macOS or Windows, start Docker Desktop before continuing.

Check that Git and Docker Compose are installed.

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

Run the remaining commands from this directory.

## 2. Configure the server

Open `.env` and configure the credentials, display name and season.

| Variable | Value |
| --- | --- |
| `ADMIN_TOKEN` | A private token for administrator access. |
| `CAELESTIS_READ_TOKEN` | A different private token for the dashboard. |
| `SERVER_NAME` | The name people should see. |
| `SEASON` | The Wplace season whose canvas you are using. |

Generate a separate value for each token.

~~~sh
openssl rand -hex 32
openssl rand -hex 32
~~~

Copy the first result into `ADMIN_TOKEN` and the second into `CAELESTIS_READ_TOKEN`. Keep `.env` out of Git.

On first startup, the backend registers the dashboard token as read-only. Do not give the frontend your administrator token.

## 3. Start the containers

~~~sh
docker compose up -d --wait
docker compose ps
~~~

Check that both containers are healthy. Inspect the logs if either fails.

~~~sh
docker compose logs --tail=100 backend frontend
~~~

## 4. Open the dashboard

Open [http://localhost:3000](http://localhost:3000) on the same machine. An empty server shows **No templates yet**.

![An empty Caelestis dashboard showing No templates yet.](images/dashboard/empty-server.png)

Connect from Wplace with your administrator token (below), then import artwork. A template appears on the dashboard once you [publish it](Templates#manage-shared-artwork).

## Connect from Wplace

Open the Caelestis panel on Wplace and choose **Settings** at the foot of its rail, then **Servers**.

Enter `http://localhost:3000` and click **Add**. For a server on another machine, use its public HTTPS address instead.

![The local server address beside the Add button.](images/settings/connection-add-local-address.png)

Click the server's name. Paste your `ADMIN_TOKEN` and click **Connect**.

![The token field and Connect button. The masked value is an example.](images/settings/connection-enter-token.png)

An invite link carries the address you connected with, so an invite made on `http://localhost:3000` only works on this machine. Before you invite painters, give the server an HTTPS address (see [What you need](Self-hosting#what-you-need)), connect with that address, and create their **Report** tokens and invite links there. See [Authentication and tokens](Authentication-and-tokens).

## Ports and volumes

| Setting | Default |
| --- | --- |
| Host address | `127.0.0.1`, accessible only from this machine |
| Host port | `3000`, set by `CAELESTIS_HTTP_PORT` |
| `data` volume | Backend database and local state, mounted at `/data` |
| `objects` volume | Artwork and tile objects, mounted at `/objects` in both containers |

The images run as UID/GID `1000`. If you replace named volumes with host directories, make them writable by that user.

## Stop or update

To stop the server:

~~~sh
docker compose down
~~~

This keeps the data volumes. Adding `--volumes` deletes them.

To update, follow [Deployment and upgrades](Deployment-and-upgrades). It takes a backup before it pulls new images. For another database or S3 storage, choose a [Docker Compose stack](Docker-Compose-stacks).
