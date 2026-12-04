import { error } from '@sveltejs/kit'
import { devTile, warmDevTiles } from '#lib/server/sky-dev-tiles.js'
import { sky, tilePng } from '#lib/server/sky-tiles.js'
import { PRERENDERED_LEVELS } from '#lib/story/sky.js'
import { dev } from '$app/env'
import type { EntryGenerator, RequestHandler } from './$types'

/**
 * The homepage sky's far tiles, one PNG per tile with stars in it, written at build. Filed under
 * the sky's version, so a changed sky ships new paths and never meets cached old tiles.
 */
export const prerender = true

export const entries: EntryGenerator = () =>
  sky.prerendered().map(({ level, x, y }) => ({
    version: sky.version,
    level: `${level}`,
    x: `${x}`,
    y: `${y}`,
  }))

export const GET: RequestHandler = async ({ params }) => {
  const [level, x, y] = [params.level, params.x, params.y].map(Number)
  if (
    params.version !== sky.version ||
    level === undefined ||
    x === undefined ||
    y === undefined ||
    !PRERENDERED_LEVELS.includes(level) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y)
  ) {
    error(404)
  }
  if (dev) warmDevTiles()
  const png = dev ? await devTile(level, x, y) : tilePng(level, x, y)
  return new Response(png, {
    headers: {
      'content-type': 'image/png',
      'cache-control': 'public, max-age=31536000, immutable',
    },
  })
}
