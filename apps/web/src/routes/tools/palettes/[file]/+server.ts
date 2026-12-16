import { error } from '@sveltejs/kit'
import { PALETTE_FORMATS, PALETTES, paletteFile } from '#lib/tools/palettes.js'
import type { EntryGenerator, RequestHandler } from './$types'

export const prerender = true

const FILES = new Map(
  PALETTES.flatMap((palette) =>
    PALETTE_FORMATS.map(
      (format) => [paletteFile(palette, format), format.encode(palette)] as const,
    ),
  ),
)

export const entries: EntryGenerator = () => [...FILES.keys()].map((file) => ({ file }))

export const GET: RequestHandler = ({ params }) => {
  const body = FILES.get(params.file)
  if (body === undefined) error(404)
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
}
