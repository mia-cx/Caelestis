# Writing pages for caelest.is

Each Markdown file here is a page on caelest.is, in the site's own layout. This README is not published (`svartz.config.ts` excludes it).

## Add a page

Create `content/<name>.md`. It is served at `/<name>/` and listed in `/sitemap.xml`. `slug` in the frontmatter sets the URL without renaming the file. The site's own routes (`/`, `/legal/`, `/sky/`) win over a page at the same URL.

```md
---
title: Blue Marble alternative
description: One or two sentences for search results and link previews, under 160 characters.
---

The first paragraph answers the page's question.
```

- `title` is the page's heading and its `<title>`, followed by " · Caelestis". Don't repeat it as a `#` heading in the body.
- `description` is the meta description and share text. The build fails without one.
- `draft: true` keeps a page out of the build.
- Start sections at `##`. Every page shares the site's share card, `src/lib/social.png`.

Run `pnpm turbo dev --filter=@caelestis/web` from the repository root and open the page to check it.

## Answers in tables

Write `:yes:`, `:no:` or `:unknown:` in a cell for a pixel-art check, cross or question mark. Screen readers hear "Yes", "No" or "Not stated". Add a short caveat after the glyph when the answer needs one:

```md
| Tool | Firefox | Dithering |
| --- | --- | --- |
| Caelestis | :yes: | :yes: |
| Other tool | :no: | :unknown: Not on its listing |
```

A table wider than the text grows out to the page's width, then scrolls inside its own box with the first column pinned, so name each row in the first column.

## Claims about other tools

Every claim about another tool cites its source, the tool's own page or listing, and says when it was checked. Put the sources under the table or paragraph that uses them:

```md
Sources: [Blue Marble on GitHub](https://github.com/…), [Chrome Web Store listing](https://chromewebstore.google.com/…). Checked on 6 December 2026.
```

Mark anything only Mia can state, such as her own story or a judgement call, with `[CHECK]` for her to write.
