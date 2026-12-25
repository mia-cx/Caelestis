/**
 * Rebuild the leaderboards' flag sheet with `node scripts/build-flags.ts` from apps/museum.
 * The flags are flag-icons', MIT licensed (static/LICENSE-flag-icons.txt), in the order of
 * Wplace's country ids.
 */
import { writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { CODES, FLAG_COLUMNS } from '../src/lib/rankings/countries.ts'

const SOURCE = 'https://cdn.jsdelivr.net/npm/flag-icons@7.5.0'
const [WIDTH, HEIGHT] = [40, 30]

const get = async (path: string) => {
  const response = await fetch(`${SOURCE}/${path}`)
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}
const codes = CODES.toLowerCase().match(/../g) ?? []
const flags = []
for (const [i, code] of codes.entries()) {
  const flag = await sharp(await get(`flags/4x3/${code}.svg`))
    .resize(WIDTH, HEIGHT, { fit: 'fill' })
    .png()
    .toBuffer()
  const [left, top] = [(i % FLAG_COLUMNS) * WIDTH, Math.floor(i / FLAG_COLUMNS) * HEIGHT]
  flags.push({ input: flag, left, top })
}
await sharp({
  create: {
    width: FLAG_COLUMNS * WIDTH,
    height: Math.ceil(codes.length / FLAG_COLUMNS) * HEIGHT,
    channels: 4,
    background: '#0000',
  },
})
  .composite(flags)
  .webp({ quality: 75, effort: 6 })
  .toFile('src/lib/rankings/flags.webp')
await writeFile('static/LICENSE-flag-icons.txt', await get('LICENSE'))
