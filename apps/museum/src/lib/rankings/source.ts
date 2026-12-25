import type { Rankings } from './types.ts'

/** Where a local server answers with sample rankings; only `vite dev` reads it. */
const SAMPLE: string | undefined = import.meta.env.DEV
  ? import.meta.env.VITE_RANKINGS_SAMPLE
  : undefined

/** The published leaderboards and alliances, or undefined while nothing is published. */
export async function openRankings(): Promise<Rankings | undefined> {
  if (!SAMPLE) return undefined
  const { openSample } = await import('./sample.ts')
  return openSample(SAMPLE)
}
