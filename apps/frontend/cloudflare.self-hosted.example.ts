// Copy this file to cloudflare.self-hosted.ts. Use the same R2 bucket and the backend Worker name
// from apps/backend/wrangler.self-hosted.toml. `vite build --mode self-hosted` reads it.
import type { Deployment } from './cloudflare.config.ts'

export default {
  name: 'caelestis-example-frontend',
  backend: 'caelestis-example-backend',
  bucket: 'caelestis-example-blobs',
} satisfies Deployment
