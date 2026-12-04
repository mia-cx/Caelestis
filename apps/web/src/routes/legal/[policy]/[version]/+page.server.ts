import { error } from '@sveltejs/kit'
import { policies, policy } from '#lib/legal/policies.js'
import type { EntryGenerator, PageServerLoad } from './$types'

export const entries: EntryGenerator = () =>
  policies().flatMap(({ slug, versions }) =>
    versions.map(({ version }) => ({ policy: slug, version })),
  )

export const load: PageServerLoad = ({ params }) => {
  const found = policy(params.policy)
  const shown = found?.versions.find(({ version }) => version === params.version)
  if (!found || !shown) error(404)
  return { policy: found, shown }
}
