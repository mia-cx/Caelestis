import { error } from '@sveltejs/kit'
import { policies, policy } from '#lib/legal/policies.js'
import type { EntryGenerator, PageServerLoad } from './$types'

export const entries: EntryGenerator = () => policies().map(({ slug }) => ({ policy: slug }))

export const load: PageServerLoad = ({ params }) => {
  const found = policy(params.policy)
  if (!found) error(404)
  return { policy: found, shown: found.current }
}
