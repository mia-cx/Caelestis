import { bindings, defineConfig, triggers, type WorkerConfig } from 'cf/config'

/** One deployment of the dashboard: its Worker, the backend Worker it reads, and its image bucket. */
export interface Deployment {
  /** The dashboard Worker's name. */
  name: string
  /** The backend Worker's name. */
  backend: string
  /** The R2 bucket that holds share images, the backend's bucket. */
  bucket: string
}

/** Copied from `cloudflare.self-hosted.example.ts` and untracked, so type checks never resolve it. */
const SELF_HOSTED = './cloudflare.self-hosted.ts'

/** The account of the official deployments. Self-hosted deploys use the signed-in account. */
const ACCOUNT_ID = '492214885e7a580ccc1d141dfdb4dc5f'

function worker({ name, backend, bucket }: Deployment) {
  return {
    name,
    compatibilityDate: '2026-08-25',
    compatibilityFlags: ['nodejs_compat'],
    previewUrls: false,
    assets: { runWorkerFirst: true },
    env: {
      ASSETS: bindings.assets(),
      CAELESTIS_BACKEND: bindings.worker({ worker: backend }),
      SOCIAL_IMAGES: bindings.r2({ name: bucket }),
    },
  } satisfies WorkerConfig
}

/**
 * The dashboard Worker for each build mode. `vite build` targets production, `--mode staging`
 * targets main's dashboard (deployed by staging.yml), and `--mode self-hosted` targets the Worker
 * in `cloudflare.self-hosted.ts`. `cf deploy --prebuilt` deploys whichever the build chose.
 */
export default defineConfig(async ({ mode }) => {
  if (mode === 'self-hosted') {
    const { default: deployment }: { default: Deployment } = await import(SELF_HOSTED)
    return { worker: { ...worker(deployment), workersDev: true } }
  }

  if (mode === 'staging') {
    const staging = worker({
      name: 'caelestis-frontend-staging',
      backend: 'caelestis-backend-staging',
      bucket: 'caelestis-blobs-staging',
    })
    return {
      accountId: ACCOUNT_ID,
      worker: {
        ...staging,
        workersDev: false,
        triggers: [triggers.fetch({ pattern: 'staging.caelest.is/frontend*', zone: 'caelest.is' })],
        // Search engines index only caelest.is.
        env: { ...staging.env, ROBOTS: bindings.text('noindex') },
      },
    }
  }

  return {
    accountId: ACCOUNT_ID,
    worker: {
      ...worker({
        name: 'caelestis-frontend',
        backend: 'caelestis-backend',
        bucket: 'caelestis-blobs',
      }),
      workersDev: false,
      domains: ['caelestis.mia.cx'],
      // The product site (apps/web) owns caelest.is. Zone routes run before its custom domain, so
      // the dashboard answers everything under /frontend. `pnpm run deploy` builds with
      // CAELESTIS_BASE_PATH=/frontend.
      triggers: [triggers.fetch({ pattern: 'caelest.is/frontend*', zone: 'caelest.is' })],
    },
  }
})
