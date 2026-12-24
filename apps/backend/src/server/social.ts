import {
  type CanvasHistory,
  type ReadApi,
  refreshSocialImages,
  storedMapTiles,
} from '@caelestis/social'
import type { ObjectStorage } from '@caelestis/storage'
import { UnreadableTileError } from '../backfill/port.js'
import { MuseumArchive } from '../museum/archive.js'

/** The season Wplace Museum records. */
const MUSEUM_SEASON = 0
/** A GIF takes hundreds of reads, so one that fails for a moment is tried again after each wait. */
const RETRY_WAITS_MS = [1_000, 5_000]

const withRetries = async <T>(read: () => Promise<T>): Promise<T> => {
  for (const wait of RETRY_WAITS_MS) {
    try {
      return await read()
    } catch (error) {
      if (error instanceof UnreadableTileError) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  return read()
}

/** The canvas's past as Wplace Museum's archive holds it. */
export const museumHistory = (archive: MuseumArchive): CanvasHistory => ({
  season: MUSEUM_SEASON,
  recorded: () => withRetries(() => archive.recorded()),
  tile: (tile, at) => withRetries(() => archive.lastSeen(tile, at)),
  requests: (tile, times) => withRetries(() => archive.requests(tile, times)),
})

/** Render and store each published template's share GIF, or only `templateId`'s. */
export const publishSocialImages = (
  read: ReadApi,
  storage: ObjectStorage,
  museumArchiveUrl: string,
  templateId?: string,
) =>
  refreshSocialImages({
    read,
    history: museumHistory(new MuseumArchive(museumArchiveUrl)),
    readMapTile: storedMapTiles(storage),
    ...(templateId === undefined ? {} : { templateId }),
    save: async (key, gif, template) => {
      await storage.put(key, gif, { contentType: 'image/gif' })
      console.log(`${template.id}: ${gif.length} bytes, published`)
    },
  })
