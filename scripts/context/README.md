# Translation context

Translators on Glossa see each message inside a screenshot of the interface that shows it, with
the message outlined. This directory makes those screenshots.

```sh
pnpm context:capture                    # every app, into .scratch/context
pnpm context:capture out userscript web # only these apps, into out/
pnpm context:upload .scratch/context http://localhost:5173
```

The capture prints how many catalog messages appear in at least one screenshot and lists the rest
in `uncovered.txt`. The `Translation context` workflow runs it on `main` and uploads when the
`GLOSSA_URL` repository variable is set, signed with the workflow's GitHub OIDC token.

## How it finds messages

The capture build swaps `@caelestis/i18n/messages` for a module that wraps every message's output
in invisible markers naming its key (`markers.mjs`, `messages.mjs`). Production builds never load
it. Before each screenshot the page strips the markers, measures where each message landed, and
puts them back afterwards (`page.mjs`). Text covered by a dialog, hidden, or scrolled out of view is
left out.

## Adding a surface

Each app owns its surfaces in `apps/<app>/context/`:

- The userscript runs for real on a stand-in `https://wplace.live/`, connected to the seeded
  backend in `backend.mjs`. `surfaces.ts` opens panels, menus and dialogs and calls `snap`. Find
  controls by the message they show: `click('panel_settings')`.
- The SvelteKit apps run their Vite dev servers (`vite-app.mjs`); list a route with `page(name, path)`.

A surface's name is the path to it: the app, then the key of each control opened on the way, such
as `userscript/settings/settings_page_keyboard`.
