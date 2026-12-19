import { TELEMETRY_SHARD_METHODS, type TelemetryCoordinator } from '../../coordination/telemetry.js'
import type { TelemetryShard } from '../../telemetry-shard.js'
import { forwardingClient } from './forwarding-object.js'

const SINGLE_SHARD_NAME = 'telemetry'

const recovered = new WeakSet<Env>()

/** Before the first request can add to a historical minute, finish its old cumulative write.
 * The archive gate holds later imports until the coordinator drains them at release. */
export const recoverPaintCounters = async (env: Env) => {
  if (recovered.has(env)) return
  await env.TELEMETRY.getByName(SINGLE_SHARD_NAME).recover()
  recovered.add(env)
}

/**
 * The telemetry shard's Durable Object holds the legacy counter archive. A stale-operation
 * rejection keeps its `name` across RPC, which the restore matches on.
 */
export const durableCounters = (namespace: DurableObjectNamespace<TelemetryShard>) =>
  forwardingClient<TelemetryCoordinator>()(
    () => namespace.getByName(SINGLE_SHARD_NAME),
    TELEMETRY_SHARD_METHODS,
  )
