import type { Handle } from '@sveltejs/kit/hooks'
import { CDN } from './lib/startup.ts'

/** Fills in where app.html's preloads point: `%player%`, the player's folder, and `%cdn%`. */
export const handle: Handle = ({ event, resolve }) =>
  resolve(event, {
    transformPageChunk: ({ html }) =>
      html.replaceAll('%player%', __PLAYER__).replaceAll('%cdn%', CDN),
  })
