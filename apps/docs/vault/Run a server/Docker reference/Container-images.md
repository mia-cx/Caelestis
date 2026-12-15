---
title: Container images
---

<!-- story: As a self-hoster, I want to pin both server images to one release, so that updates happen only when I choose. -->
<!-- findings: N88, A68 -->

Compose runs the `latest` backend and frontend images from Docker Hub. Pin both to one server release when you want updates only on your schedule.

## Images and architectures

| Image | Docker Hub | GHCR |
| --- | --- | --- |
| Backend | `miacx/caelestis-backend` | `ghcr.io/mia-cx/caelestis-backend` |
| Frontend | `miacx/caelestis-frontend` | `ghcr.io/mia-cx/caelestis-frontend` |

The release workflow builds `linux/amd64` and `linux/arm64`. Both images run on Node.

## Find a release pair

Open [GitHub releases](https://github.com/mia-cx/Caelestis/releases) and look for a release titled **Caelestis server** followed by the version pair.

The `*-dockerhub-image.txt` and `*-ghcr-image.txt` assets contain immutable image references. Use both references from one release and registry. To run your own code instead, [build from a checkout](Update-safely#docker-from-a-checkout).

Pair tags include both app versions, such as `backend-1.2.3-frontend-4.5.6`. That is a format example, not a version to copy.

## Pin a release

Copy both image references into `.env`.

~~~dotenv
CAELESTIS_BACKEND_IMAGE=replace-with-the-backend-image-reference
CAELESTIS_FRONTEND_IMAGE=replace-with-the-frontend-image-reference
~~~

Pull and start the pair with your usual Compose file list.

~~~sh
docker compose pull
docker compose up -d --wait
~~~

Include your database and storage overlays as described in [Docker Compose stacks](Docker-Compose-stacks). Remove both lines to return to `latest`.

## Container settings

| Setting | Value |
| --- | --- |
| Application UID/GID | `1000:1000` |
| Listener port | `3000` in each Compose container |
| Backend persistent directory | `/data` |
| Shared filesystem objects | `/objects` |
| Health endpoints | `/health/live` and `/health/ready` |

Before changing versions, follow [Deployment and upgrades](Update-safely).
