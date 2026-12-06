import { prepareHostVault, vaults } from 'virtual:svartz/host'
import { noteStylesheets } from '@svartz/ui/runtime'
import { error, redirect } from '@sveltejs/kit'
import type { EntryGenerator, PageServerLoad } from './$types'

// Pages from content/ are documents, as policies are: plain HTML, no client JavaScript.
export const csr = false

/** The one vault, mounted at the root (svartz.config.ts). Its tag and folder listings get no page. */
const { notes, redirects } = vaults[0].artifacts.index.routes

export const entries: EntryGenerator = () =>
  [...notes, ...Object.keys(redirects)].map((pathname) => ({ slug: pathname.slice(1, -1) }))

export const load: PageServerLoad = async ({ url }) => {
  const destination = redirects[url.pathname]
  if (destination) redirect(308, destination)
  if (!notes.includes(url.pathname)) error(404)
  const note = (await prepareHostVault(url.pathname))?.artifacts.vault.note(url.pathname)
  if (!note) error(404)
  // The authored description, not Svartz's first-paragraph fallback: a page without one fails
  // the build.
  const { description } = note.entry.properties
  if (typeof description !== 'string' || !description.trim()) {
    throw new Error(`The content/ page at ${url.pathname} needs a description in its frontmatter`)
  }
  return {
    pathname: url.pathname,
    title: note.entry.title,
    description,
    stylesheets: await noteStylesheets(url.pathname),
  }
}
