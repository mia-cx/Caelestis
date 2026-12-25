import {
  alarmWatcher,
  cloudflareBindings,
  cloudflareConfig,
  durablePresenceRooms,
} from './adapters/cloudflare/bindings.js'
import { recoverPaintCounters } from './adapters/cloudflare/do-counter-store.js'
import { durableLiveSync } from './adapters/cloudflare/do-status-read-model.js'
import { measureRequest } from './metrics/request-metrics.js'
import { type Backend, composeBackend } from './server/compose.js'
import { unmounted } from './server/config.js'
import { jobsAt } from './server/jobs.js'

export { AlarmWatcher } from './alarm-watcher.js'
export { PresenceObject } from './presence-object.js'
export { StatusReadModelObject } from './status-read-model-object.js'
export { TelemetryShard } from './telemetry-shard.js'
export { TemplateBackfillObject } from './template-backfill-object.js'

const backends = new WeakMap<Env, Backend>()

const backendFor = (env: Env): Backend => {
  const held = backends.get(env)
  if (held !== undefined) return held
  const config = cloudflareConfig(env)
  const created = composeBackend(
    {
      ...cloudflareBindings(env),
      serverId: config.serverId,
      connectLive: durableLiveSync(env.STATUS_READ_MODEL),
      presenceRoom: durablePresenceRooms(env),
      backfill: (name) => env.TEMPLATE_BACKFILL.getByName(name),
      scheduleAlarms: () => alarmWatcher(env).schedule(),
    },
    config,
  )
  backends.set(env, created)
  return created
}

/**
 * The request as the app sees it, without `BASE_PATH`, or null when it is outside the mount.
 * `ROOT_HOST` serves the API without the shared site's prefix.
 */
const requestAtBasePath = (
  request: Request,
  basePath: string | undefined,
  rootHost: string | undefined,
): Request | null => {
  if (basePath === undefined) return request
  const url = new URL(request.url)
  if (url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) {
    return url.hostname === rootHost ? request : null
  }
  return unmounted(request, basePath)
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const mountedRequest = requestAtBasePath(request, cloudflareConfig(env).basePath, env.ROOT_HOST)
    if (mountedRequest === null) {
      return measureRequest(
        env.REQUEST_METRICS,
        request,
        'other',
        async () => new Response('Not Found', { status: 404 }),
      )
    }

    await recoverPaintCounters(env)
    return measureRequest(
      env.REQUEST_METRICS,
      mountedRequest,
      new URL(mountedRequest.url).pathname,
      // The context lets routes finish work after their reply, such as moderation sightings.
      async () => backendFor(env).app.fetch(mountedRequest, undefined, ctx),
    )
  },

  async scheduled(controller, env, ctx): Promise<void> {
    await recoverPaintCounters(env)
    const { jobs } = backendFor(env)
    for (const name of jobsAt(controller.cron)) ctx.waitUntil(jobs[name]())
  },
} satisfies ExportedHandler<Env>
