# Caelestis

[![Install userscript](https://img.shields.io/badge/Install-userscript-6d28d9)](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js)
[![Userscript downloads](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/mia-cx/Caelestis/main/badges/userscript-downloads.json)](https://github.com/mia-cx/Caelestis/releases)
[![Discord server](https://img.shields.io/discord/1157300973618872411?label=Discord&logo=discord&logoColor=white)](https://discord.gg/b7gQFHhQkk)
[![Latest release](https://img.shields.io/github/v/release/mia-cx/Caelestis?label=latest%20release)](https://github.com/mia-cx/Caelestis/releases/latest)
[![Userscript CI](https://github.com/mia-cx/Caelestis/actions/workflows/userscript-ci.yml/badge.svg)](https://github.com/mia-cx/Caelestis/actions/workflows/userscript-ci.yml)

https://github.com/user-attachments/assets/3cf4473d-d0cc-4b05-a60d-8f0f7f8d8ab1

Caelestis adds image templates and painting tools to [Wplace](https://wplace.live).
Place your artwork on the map, adjust how the overlay looks, and find the pixels that still need painting.

Local templates work without a server. Connect to a server to share artwork and progress with a group.
Its web dashboard shows templates, contributions, and timelapses outside Wplace.

## Install

<a href="https://addons.mozilla.org/en-US/firefox/addon/caelestis/"><img alt="Get the add-on for Firefox" src="apps/docs/vault/images/install/banner-firefox-add-ons.svg" height="60"></a> <a href="https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb"><img alt="Available in the Chrome Web Store" src="apps/docs/vault/images/install/banner-chrome-web-store.png" height="60"></a>

Other browsers can run the [Caelestis userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) in a userscript manager.

Open Wplace and click the Caelestis moon. If you already use the userscript, leave it enabled when you install the extension so your settings transfer. Follow the [installation guide](https://caelest.is/docs/start-here/install/) or [place your first template](https://caelest.is/docs/start-here/your-first-template/).

## Templates

Use the [template studio](https://caelest.is/docs/paint/prepare-an-image/) to crop, scale and dither an image with Wplace colours. On the world map you can also import Blue Marble and native `.wplace` files at their saved positions. Work on an alliance HQ, avatar or banner inside its editor.

Organise artwork with folders, tags and filters. Export the artwork as PNG or keep its placement in a `.wplace` file. Back up local templates before clearing Wplace's site data.

![The Caelestis template tree beside a placed Wplace overlay.](apps/docs/vault/images/overview/hero.png)

## Painting

Choose Small pixel, Full pixel, Corner or Diamond markers, then adjust their size, rounding, opacity and outlines.
Wplace's picker reads template colours directly on the map.

Mark mismatches or work for the selected colour, and navigate to unfinished pixels.
Press `Shift+/` for your current keyboard shortcuts.

![The Wplace palette and the pixels that need the selected colour.](apps/docs/vault/images/painting/target-markers.png)

## Paint with a group

Connect to a group's server to use its shared templates and per-colour progress.
Painters can share their viewports and drafts, and draw claims around areas they plan to paint.
Activity reports, tile sharing and presence have separate settings.

The dashboard shows progress, painting pace and contributions. Drag the blue line on the graph to see the artwork at that moment in the player from [Wplace Museum](https://wplace.museum/).

![A server template with timelapse and progress controls.](docs/assets/readme/dashboard-timelapse.png)

## Run your own server

The backend stores shared artwork and progress. The frontend serves the dashboard.
Run both with [Docker](https://caelest.is/docs/run-a-server/run-with-docker/)
or [Cloudflare](https://caelest.is/docs/run-a-server/deploy-on-cloudflare/).

Docker uses SQLite and filesystem storage by default. The [self-hosting guides](https://caelest.is/docs/run-a-server/choose-a-deployment/)
also cover PostgreSQL, CNPG, S3, and Kubernetes.

## Guides

| Task | Guide |
| --- | --- |
| Import and organise artwork | [Templates](https://caelest.is/docs/your-templates/bring-templates-in/) |
| Adjust pixels, outlines, and markers | [Overlay and painting](https://caelest.is/docs/paint/make-the-overlay-readable/) |
| Join a group's server | [Connect to a server](https://caelest.is/docs/start-here/join-your-groups-server/) |
| Change sharing or keyboard bindings | [Settings and shortcuts](https://caelest.is/docs/reference/settings-and-shortcuts/) |
| Fix a problem | [Troubleshooting](https://caelest.is/docs/reference/troubleshooting/) |

## Project links

- [Documentation](https://caelest.is/docs/)
- [Dashboard](https://caelest.is)
- [Releases](https://github.com/mia-cx/Caelestis/releases)
- [The Quilt Discord](https://discord.gg/b7gQFHhQkk)
- [Issue tracker](https://github.com/mia-cx/Caelestis/issues)

## Contribute

Read the [contribution guide](CONTRIBUTING.md) before opening a pull request. Use the
[issue forms](https://github.com/mia-cx/Caelestis/issues/new/choose) for bugs and feature
ideas. Report vulnerabilities through the [security process](SECURITY.md), not a public issue.

<a href="https://0rwx.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://0rwx.com/static/AI-W-dark.svg">
    <img alt="AI:W" src="https://0rwx.com/static/AI-W-light.svg" height="48">
  </picture>
</a>
