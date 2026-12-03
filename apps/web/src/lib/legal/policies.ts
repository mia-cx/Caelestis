import { marked } from 'marked'

/**
 * Legal policies, one Markdown file per version: `src/legal/<policy>/<YYYY-MM-DD>.md`, named for
 * the day it takes effect. Front matter gives `title` and `summary`, a line on what that version
 * changed. The newest version in effect is current; every version keeps its own page.
 */

export interface PolicyVersion {
  readonly policy: string
  /** The date the version takes effect, as `YYYY-MM-DD`. */
  readonly version: string
  readonly title: string
  readonly summary: string
  readonly html: string
}

export interface Policy {
  readonly slug: string
  readonly current: PolicyVersion
  /** Newest first. */
  readonly versions: readonly PolicyVersion[]
}

const FILE = /\/src\/legal\/([a-z-]+)\/(\d{4}-\d{2}-\d{2})\.md$/
const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n/

const sources = import.meta.glob<string>('/src/legal/*/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
})

/** Read `key: value` lines; legal front matter holds plain strings only. */
function frontMatter(path: string, source: string): { fields: Map<string, string>; body: string } {
  const match = FRONT_MATTER.exec(source)
  if (!match?.[1]) throw new Error(`${path} needs front matter with a title and summary`)
  const fields = new Map(
    match[1].split('\n').map((line) => {
      const colon = line.indexOf(':')
      return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()] as const
    }),
  )
  return { fields, body: source.slice(match[0].length) }
}

function parse(path: string, source: string): PolicyVersion {
  const file = FILE.exec(path)
  if (!file?.[1] || !file[2]) throw new Error(`${path} must be src/legal/<policy>/<YYYY-MM-DD>.md`)
  const { fields, body } = frontMatter(path, source)
  const title = fields.get('title')
  const summary = fields.get('summary')
  if (!title || !summary) throw new Error(`${path} needs a title and a summary`)
  return {
    policy: file[1],
    version: file[2],
    title,
    summary,
    html: marked.parse(body, { async: false }),
  }
}

const ALL = Object.entries(sources)
  .map(([path, source]) => parse(path, source))
  .sort((a, b) => b.version.localeCompare(a.version))

/** Policies as of `today` (`YYYY-MM-DD`): a version dated later is listed but not yet current. */
export function policies(today = new Date().toISOString().slice(0, 10)): Policy[] {
  const slugs = [...new Set(ALL.map((version) => version.policy))]
  return slugs.map((slug) => {
    const versions = ALL.filter((version) => version.policy === slug)
    const current = versions.find((version) => version.version <= today) ?? versions.at(-1)
    if (!current) throw new Error(`No versions of ${slug}`)
    return { slug, current, versions }
  })
}

export const policy = (slug: string): Policy | undefined =>
  policies().find((entry) => entry.slug === slug)

/** "30 November 2026", for a `YYYY-MM-DD` version. */
export const formatVersion = (version: string): string =>
  new Date(`${version}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
