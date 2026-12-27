import type { Measured, Measurement } from './measure.ts'
import { measureMp4 } from './mp4.ts'
import { loadPlayer } from './player.ts'

async function measure(asked: Measurement): Promise<number> {
  const { settings, sources, basemap, credit, video } = asked
  const [player, mp4] = await Promise.all([loadPlayer(), video && measureMp4(video)])
  const bytes = await player.measureFile(
    settings,
    sources,
    basemap,
    credit?.rgba,
    credit?.width ?? 0,
    mp4?.add,
    mp4?.ready,
  )
  return mp4 ? mp4.finish() : bytes
}

self.onmessage = async ({ data }: MessageEvent<Measurement>) => {
  const answer: Measured = await measure(data).then(
    (bytes) => ({ bytes }),
    (reason) => ({ error: String(reason) }),
  )
  self.postMessage(answer)
}
