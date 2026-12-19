import { durableCoordinatorDatabase } from './adapters/cloudflare/coordinator-database.js'
import { d1Connection } from './adapters/cloudflare/d1-connection.js'
import { forwardingObject } from './adapters/cloudflare/forwarding-object.js'
import { TELEMETRY_SHARD_METHODS, TelemetryCoordinator } from './coordination/telemetry.js'

export class TelemetryShard extends forwardingObject<TelemetryCoordinator>()(
  TELEMETRY_SHARD_METHODS,
) {
  protected readonly target: TelemetryCoordinator
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.target = new TelemetryCoordinator(
      durableCoordinatorDatabase(ctx.storage),
      d1Connection(env.DB),
    )
    void ctx.blockConcurrencyWhile(() => this.target.initialize())
  }

  /** Keep an old deployment's wakeup alive through an outage, even after platform retries. */
  override async alarm() {
    try {
      await this.target.recover()
    } catch (error) {
      console.error('Could not recover pending paint counters', error)
      const retryMs = 60_000
      await this.ctx.storage.setAlarm(Date.now() + retryMs)
    }
  }
}
