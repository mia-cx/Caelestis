# Translation context

Translators on Glossa see each message inside a screenshot of the interface that shows it, with
the message outlined. This directory makes those screenshots.

```sh
pnpm context:capture                    # every app, into .scratch/context
pnpm context:capture out userscript web # only these apps, into out/
pnpm context:upload .scratch/context http://localhost:5173
```

The museum needs its Wasm player built first: `pnpm --filter @caelestis/wplace-museum player`, with
rustup's `wasm32-unknown-unknown` target and `wasm-bindgen-cli` installed.

The capture prints how many catalog messages appear in at least one screenshot and lists the rest
in `uncovered.txt`. The `Translation context` workflow runs it on `main` and uploads when the
`GLOSSA_URL` repository variable is set, signed with the workflow's GitHub OIDC token.

## One Glossa project per app

Each app's catalog, `packages/i18n/messages/<app>/`, is its own Glossa project: `caelestis-userscript`,
`caelestis-dashboard`, `caelestis-website` and `caelestis-museum`. One capture covers them all, and
the upload sends each project the screenshots that show at least one of its messages, with only its
messages outlined (`split.mjs`). When one project's upload fails, the others are still sent and the
command exits with an error.

## How it finds messages

The capture build swaps `@caelestis/i18n/messages` for a module that wraps every message's output
in invisible markers naming its key (`markers.mjs`, `messages.mjs`). Production builds never load
it. Before each screenshot the page strips the markers, measures where each message landed, and
puts them back afterwards (`page.mjs`). Text covered by a dialog, hidden, or scrolled out of view is
left out.

## Renders

Beside each screenshot, the capture saves a render: the page as one static HTML document with the
markers still in, so Glossa can show a translator's draft in the real layout (`render.mjs`). Glossa
serves it in a sandboxed iframe, swaps the marked text for the draft, and highlights it.

```text
manifest.json         keys (catalog keys in marker order), assets, and per screenshot an
                      optional render: { file, viewport, clip }, in CSS pixels
<surface>.png
renders/<surface>.html
assets/<hash>.<ext>   stylesheets (fonts inlined) and images, shared by every render
```

A render has no scripts and loads nothing but `../assets/` and `data:` URLs. Shadow roots become
declarative shadow DOM. Form values, open dialogs, details and popovers (`data-glossa-open`), and
scroll offsets (`data-glossa-scroll="<left>,<top>"`) become attributes; canvases become images. A
surface whose render fails keeps its screenshot without one.

## Adding a surface

Each app owns its surfaces in `apps/<app>/context/`:

- The userscript runs for real on a stand-in `https://wplace.live/`, connected to the seeded
  backend in `backend.mjs`. `surfaces.ts` opens panels, menus and dialogs and calls `snap`. Find
  controls by the message they show: `click('panel_settings')`.
- Wplace Museum runs its real player on a stand-in archive (`archive.mjs`): one Wplace tile from the
  codec's test fixtures, served by the dev server in place of the CDN. Nothing leaves the machine.
- The other SvelteKit apps run their Vite dev servers (`vite-app.mjs`); list a route with `page(name, path)`.

A surface's name is the path to it: the app, then the key of each control opened on the way, such
as `userscript/settings/settings_page_keyboard`.
