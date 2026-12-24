import { workerData } from 'node:worker_threads'
import { httpApi } from '@caelestis/social'
import { closeObjectStorage, nodeObjectStorage } from '@caelestis/storage/node'
import { publishSocialImages } from '../server/social.js'

const storage = nodeObjectStorage(process.env)
const {
  api,
  readToken,
  museumArchiveUrl,
}: { api: string; readToken: string; museumArchiveUrl: string } = workerData
try {
  await publishSocialImages(httpApi(new URL(api), readToken), storage, museumArchiveUrl)
} finally {
  closeObjectStorage(storage)
}
