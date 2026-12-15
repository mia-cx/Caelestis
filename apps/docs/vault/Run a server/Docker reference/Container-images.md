---
title: Container images
---

By default, Docker runs the newest published backend and frontend, tagged `latest`. Pin both to one server release when you want updates only when you choose them.

## Images and architectures

| Image | Docker Hub | GHCR |
| --- | --- | --- |
| Backend | `miacx/caelestis-backend` | `ghcr.io/mia-cx/caelestis-backend` |
| Frontend | `miacx/caelestis-frontend` | `ghcr.io/mia-cx/caelestis-frontend` |

Every release has images for `linux/amd64` and `linux/arm64`, and both run on Node.js. Older releases also had `-node` and `-bun` tags. Backend 2.0.0 dropped those tags, so switch to the plain release tags.

## Find a release pair

Open [GitHub releases](https://github.com/mia-cx/Caelestis/releases) and pick a release titled **Caelestis server**, followed by its backend and frontend versions.

Under **Assets**, the files `backend-dockerhub-image.txt` and `frontend-dockerhub-image.txt` each hold one image reference that never changes. For GHCR, use the `-ghcr-image.txt` files instead. Take both references from the same release and the same registry.

Each release also tags both images with the pair of versions, such as `backend-2.1.0-frontend-1.3.1`.

## Pin a release

Put both references in `.env`. With the files from a release, the lines look like this:

~~~dotenv
CAELESTIS_BACKEND_IMAGE=docker.io/miacx/caelestis-backend@sha256:<digest from backend-dockerhub-image.txt>
CAELESTIS_FRONTEND_IMAGE=docker.io/miacx/caelestis-frontend@sha256:<digest from frontend-dockerhub-image.txt>
~~~

On a new server, set them before the first `docker compose up`. On a running server, set them as part of [Update safely](Update-safely#docker), which backs up first. Remove both lines to go back to `latest`.

To run images you built yourself, name their tags here instead. [Docker from a checkout](Update-safely#docker-from-a-checkout) shows the build commands.

## Container settings

| Setting | Value |
| --- | --- |
| User and group ID | `1000:1000` |
| Port inside each container | `3000` |
| Backend data folder | `/data` |
| Shared artwork folder, with filesystem storage | `/objects` |
| Health checks | `/health/live` and `/health/ready` |
