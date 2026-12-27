/** Measuring how large an export's file will be (`measureFile` in player.ts), in a worker, so the
 * map stays smooth however large its frames are. */

import type { ExportSettings } from './export.ts'
import type { Mp4Settings } from './mp4.ts'

/** An export to measure, as `exportArea` takes it. */
export type Measurement = {
  settings: ExportSettings
  /** The URLs of the timelapses it reads. */
  sources: string[]
  basemap?: Uint8Array
  credit?: { rgba: Uint8Array; width: number }
  /** For an MP4. */
  video?: Mp4Settings
}
export type Measured = { bytes: number } | { error: string }

/** Resolves to about the file's size in bytes, or rejects with why there is none. Aborting
 * `signal` stops it at once. */
export function measureFile(measurement: Measurement, signal: AbortSignal): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>()
  if (signal.aborted) return Promise.reject(signal.reason)
  const worker = new Worker(new URL('./measure.worker.ts', import.meta.url), { type: 'module' })
  signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  worker.onmessage = ({ data }: MessageEvent<Measured>) =>
    'bytes' in data ? resolve(data.bytes) : reject(new Error(data.error))
  worker.onerror = ({ message }) => reject(new Error(message))
  worker.postMessage(measurement)
  return promise.finally(() => worker.terminate())
}
