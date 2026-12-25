import type { Rankings } from './types.ts'

/** Rankings from a local sample server, which answers each question as JSON. */
export async function openSample(base: string): Promise<Rankings> {
  const ask = async (path: string, t: number, signal?: AbortSignal) => {
    const response = await fetch(`${base}/${path}?t=${t}`, { signal })
    if (!response.ok) throw new Error(`GET ${path}: ${response.status}`)
    return (await response.json()) ?? undefined
  }
  return {
    start: await ask('start', 0),
    world: (kind, period, t, signal) => ask(`world/${kind}/${period}`, t, signal),
    region: (region, kind, t, signal) => ask(`region/${region}/${kind}`, t, signal),
    headquarters: (t, signal) => ask('headquarters', t, signal),
    alliance: (id, t, signal) => ask(`alliance/${id}`, t, signal),
  }
}
