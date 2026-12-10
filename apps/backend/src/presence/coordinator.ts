import {
  CAPTURE_RTT_GAP_MS,
  type CaptureRun,
  decodePresenceDraftMask,
  LATENCY_FRESH_MS,
  LATENCY_REPORT_GAP_MS,
  MAX_PRESENCE_MASK_BITS,
  MAX_PRESENCE_MESSAGE_CODE_UNITS,
  MAX_PRESENCE_MESSAGES_PER_SECOND,
  MAX_PRESENCE_PEERS,
  MAX_PRESENCE_SUBSCRIBERS,
  MAX_PRESENCE_SUBSCRIBERS_PER_CLIENT,
  PRESENCE_INTEREST_PADDING,
  PRESENCE_PROTOCOL_V1,
  PRESENCE_STALE_MS,
  PRESENCE_TICK_MS,
  type PresenceBan,
  type PresenceBanScope,
  type PresenceDraft,
  type PresencePeer,
  type PresenceRect,
  type PresenceServerEvent,
  padRect,
  quantiseRect,
  REGION_CLAIM_TTL_MS,
  type RegionClaim,
  rectCentreDistance,
  rectsIntersect,
  sameRect,
  satisfiesScope,
  type TerritoryTeam,
  uuidV7,
  type WplaceUserId,
} from '@caelestis/shared'
import { PresenceClientEvent } from '@caelestis/wire-schema'
import { Schema } from 'effect'
import type { AccessTokenStore } from '../auth/store.js'
import { hashToken } from '../auth/tokens.js'
import { createLiveSessionFence, type LiveHost, type LiveSocket } from '../live/session.js'
import type { IngestTimingSnapshot, IngestTimings } from '../metrics/ingest-timing.js'
import { ownedRegionIds, type RegionOwner, type RegionStore } from '../work/region-store.js'
import {
  BANNED_CLOSE,
  BANNED_REASON,
  browserHashes,
  type PresenceBanStore,
  type StoredPresenceBan,
} from './ban-store.js'
import {
  applyCaptureEvent,
  type CaptureSeatOwner,
  captureSessions,
  captureStartLog,
  connectedCaptures,
  leaveCaptures,
  newlyStarted,
  privateCaptureSessions,
  reseatCaptures,
  sentCaptures,
} from './capture.js'
import { presenceRectWithinSurface } from './geometry.js'
import { PeerGrid } from './peer-grid.js'
import type { PresenceConnection, PresenceRoomId, ServerBanRoutes } from './port.js'

interface Attachment extends Omit<PresenceConnection, 'browserHash'> {
  /** Absent on a socket attached before browser hashes, which hibernation can keep past a deploy. */
  readonly browserHash?: string
  readonly sessionId: string
  readonly viewport: PresenceRect | null
  readonly draftRect: PresenceRect | null
  readonly draftPixels: number
  // Tuples keep 16 large world rects around 450 JSON bytes rather than 700. Together with
  // a 128-character name and all connection fields, the attachment stays below 2,048 bytes.
  // Optional for sockets attached before quick claims were introduced.
  readonly quickClaims?: readonly (readonly [number, number, number, number])[]
  /**
   * The draft's rect and pixel count when the session left a private lobby, which stays out of
   * everyone's view: the tab sending it again, as its heartbeat does, shares nothing until it
   * sends another. Kept here, not in process memory, so it outlasts hibernation.
   */
  readonly withheld?: readonly [number, number, number, number, number] | undefined
  /**
   * The viewport and draft serve only this session's lookups and its capture lobby
   * (`PresenceUpdate.lookupOnly`): anyone outside the lobby sees only its quick claims.
   */
  readonly lookupOnly?: true | undefined
  readonly lastSeenAt: number
  readonly closed?: boolean
  readonly renewedAt?: number
  /** On an event server, the event team the session last reported. */
  readonly team?: TerritoryTeam
  /** The session's tab has its capture lobby switched off (`PresenceUpdate.captureLobby`). */
  readonly captureOff?: true | undefined
  /** The session's tab has a capture lobby Ready button, as it said with its team. */
  readonly captureReady?: true
  /** The session's tab reads a spur, as it said with its team. */
  readonly captureSpur?: true
  /** The session's tab reads a countdown's steps, as it said with its team. */
  readonly captureSteps?: true
  /** The session's tab reads lobbies past 16 painters, as it said with its team. */
  readonly captureWide?: true
  /**
   * On an event server, the round trip to Wplace the session last sent (`capture-rtt`) and when it
   * arrived, for ordering a lobby by latency while it is fresh (`LATENCY_FRESH_MS`). Kept on the
   * socket only, never sent to anyone.
   */
  readonly wplaceRttMs?: number
  readonly wplaceRttAt?: number
}

/**
 * The socket's presence attachment, or null when it holds none. A hibernated socket can outlive
 * the deploy that attached it, so the fields every tick relies on are checked, not assumed.
 */
const attachmentOf = (socket: LiveSocket): Attachment | null => {
  const attachment: unknown = socket.deserializeAttachment()
  if (typeof attachment !== 'object' || attachment === null) return null
  const held = attachment as Partial<Record<keyof Attachment, unknown>>
  const painter = held.painter
  const rectOrNull = (value: unknown) => value === null || typeof value === 'object'
  return typeof held.sessionId === 'string' &&
    typeof held.tokenHash === 'string' &&
    typeof held.credentialScope === 'string' &&
    typeof held.anonymous === 'boolean' &&
    typeof held.lastSeenAt === 'number' &&
    typeof held.draftPixels === 'number' &&
    rectOrNull(held.viewport) &&
    rectOrNull(held.draftRect) &&
    typeof painter === 'object' &&
    painter !== null &&
    'wplaceUserId' in painter &&
    typeof painter.wplaceUserId === 'number'
    ? (attachment as Attachment)
    : null
}

/** What this process remembers about one session. Hibernation forgets it; recovery rebuilds it. */
interface SessionState {
  mask?: string | undefined

  /** When its recent messages arrived, for the per-second limit. */
  rate: number[]
  /** The peers it was last sent, or undefined until it is owed a ready event. */
  sent?: Set<string>
  /** The online count it was last sent. */
  onlineSent?: number
  /** The region version and owned ids it was last sent. */
  claimsSent?: { readonly version: number; readonly owned: string }
  /** When its last latency report was logged. */
  latencyAt?: number
  /** When its last `capture-rtt` was kept. */
  rttAt?: number
}

/** An open socket with the attachment read once for the operation at hand. */
interface LiveSession {
  readonly socket: LiveSocket
  readonly held: Attachment
}

const CLAIM_RENEW_INTERVAL_MS = 60 * 60 * 1_000
/**
 * Storage key of one team's capture lobbies in the room, so they survive hibernation. Single runs
 * stored under `capture-run:<team>` before lobbies are never read.
 */
const captureKey = (team: TerritoryTeam): string => `capture-runs:${team}`

/**
 * Storage keys of an event server's usage counts: the room's own salt, the totals, and one record
 * per painter under a salted hash of their Wplace id, so no id is stored.
 */
const USAGE_SALT_KEY = 'usage:salt'
const USAGE_TOTALS_KEY = 'usage:totals'
const USAGE_PAINTER_PREFIX = 'usage:painter:'
/**
 * A browser whose tab clicked Paint at a slot for its painter, by its connection hash: the token's
 * hash with the browser's own random id, which no other browser can claim.
 */
const autoPaintKey = (clientHash: string): string => `mismatch:client:${clientHash}`

/** How many painters an event server has seen, and how many of them their tab clicked Paint for. */
interface UsageTotals {
  readonly painters: number
  readonly autoPaint: number
}

/** One painter's usage record: whether their tab ever clicked Paint at a slot for them. */
interface UsagePainter {
  readonly autoPaint?: true
}

/** The room's own (`event`) bans, in the room's storage. Server bans live in SQL. */
const BANS_KEY = 'bans'

/**
 * Whether a connection's painter or browser is banned. An administrator's credential never is, so
 * an administrator can always connect and lift a ban. A socket without a browser hash matches by
 * its painter alone.
 */
const isBanned = (
  bans: readonly StoredPresenceBan[],
  {
    painter,
    browserHash,
    credentialScope,
  }: Pick<Attachment, 'painter' | 'browserHash' | 'credentialScope'>,
): boolean =>
  !satisfiesScope(credentialScope, 'admin') &&
  bans.some(
    (ban) =>
      ban.wplaceUserId === painter.wplaceUserId ||
      (browserHash !== undefined && ban.browsers.includes(browserHash)),
  )

/** `held`, or a new ban, of `target`'s painter, with `target`'s browser added when it has one. */
const banOf = (
  held: StoredPresenceBan | undefined,
  { painter, browserHash }: Pick<Attachment, 'painter' | 'browserHash'>,
): StoredPresenceBan => ({
  wplaceUserId: painter.wplaceUserId,
  displayName: held?.displayName ?? painter.displayName,
  at: held?.at ?? Date.now(),
  browsers: [
    ...new Set([...(held?.browsers ?? []), ...(browserHash === undefined ? [] : [browserHash])]),
  ],
})

/** The list an administrator sees, without the browser hashes. */
const listed = (bans: readonly StoredPresenceBan[], scope: PresenceBanScope): PresenceBan[] =>
  bans.map(({ wplaceUserId, displayName, at }) => ({ wplaceUserId, displayName, at, scope }))

/** The first userscript that never clicks Paint at a capture slot. */
const HAND_PAINT_VERSION = [1, 8, 14] as const
/** Close code for a session refused as an older client than this server serves. */
const MISMATCH_CLOSE = 4009
const MISMATCH_REASON = 'server mismatch'

/** Whether a client's `major.minor.patch` is at least `HAND_PAINT_VERSION`; false when unknown. */
const handPaints = (version: string | undefined): boolean => {
  const parts = version?.split('.').map(Number) ?? []
  for (const [index, least] of HAND_PAINT_VERSION.entries()) {
    const part = parts[index]
    if (part === undefined) return false
    if (part !== least) return part > least
  }
  return true
}

/** The earliest claim expiry. The room's identity is stored beside it but read from the room. */
interface RegionExpiry extends PresenceRoomId {
  readonly at: number | null
}

/** Repack a mask after snapping its rectangle outward; the bit origins must move together. */
const quantisedDraft = (draft: PresenceDraft): PresenceDraft => {
  const rect = quantiseRect(draft.rect)
  if (sameRect(rect, draft.rect)) return draft
  const bits = rect.w * rect.h
  if (draft.mask === undefined || bits > MAX_PRESENCE_MASK_BITS)
    return { rect, pixels: draft.pixels }
  const source = decodePresenceDraftMask(draft)
  if (source === null) return { rect, pixels: draft.pixels }
  const bytes = new Uint8Array(Math.ceil(bits / 8))
  for (let bit = 0; bit < source.length; bit++) {
    if (source[bit] !== 1) continue
    const x = draft.rect.x - rect.x + (bit % draft.rect.w)
    const y = draft.rect.y - rect.y + Math.floor(bit / draft.rect.w)
    const target = y * rect.w + x
    bytes[target >> 3] = (bytes[target >> 3] ?? 0) | (128 >> (target & 7))
  }
  return { rect, pixels: draft.pixels, mask: btoa(String.fromCharCode(...bytes)) }
}

/** The sessions whose lobby differs between `before` and `after`, each keyed by session. */
const regroupedSessions = (
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] =>
  [...new Set([...before.keys(), ...after.keys()])].filter(
    (sessionId) => before.get(sessionId) !== after.get(sessionId),
  )

/** One hibernating room per season and drawing surface. Only region claims live in D1. */
export interface PresenceHost<Client> extends LiveHost<Client> {
  waitUntil(work: Promise<unknown>): void
}

/** One presence room: the sessions of one season and drawing surface. */
export class PresenceCoordinator<Client> {
  private readonly sessions = createLiveSessionFence()
  private readonly local = new Map<string, SessionState>()
  /** Sessions whose peer state changed since the last tick, including ones that left. */
  private readonly dirty = new Set<string>()
  private regionSnapshot: string | null = null
  private regionVersion = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  /** When the last tick started, so the next one keeps to the tick interval however long it ran. */
  private tickStartedAt = Number.NEGATIVE_INFINITY
  private stopped = false
  /** Per team, lobby changes one at a time, each reading the lobbies the previous one stored. */
  private readonly captureQueues = new Map<TerritoryTeam, Promise<readonly CaptureRun[]>>()
  /** Each lobby member's lobby, and each private one's, as the last tick selected peers by. */
  private lobbySeen = new Map<string, string>()
  private privateSeen = new Map<string, string>()
  /** This room's bans, read once and kept as they are written. */
  private bans: Promise<readonly StoredPresenceBan[]> | null = null
  /** This room's record with its status shard, made once per process (`ServerBanRoutes.register`). */
  private registered: Promise<void> | null = null
  /** Whether this instance checked its restored sessions against server bans (`resume`). */
  private resumed = false
  /** This room's usage salt, read or made once. */
  private usageSalt: Promise<string> | null = null

  constructor(
    private readonly state: PresenceHost<Client>,
    private readonly room: PresenceRoomId,
    private readonly sql: AccessTokenStore & PresenceBanStore & { readonly regions: RegionStore },
    /** This room's own collector, as a Durable Object's isolate gives each room. */
    private readonly timings: IngestTimings,
    /**
     * Record that this room may hold sessions of a credential, so revoking it reaches the room even
     * while it hibernates.
     */
    private readonly routeRevocation: (tokenHash: string) => Promise<void>,
    /**
     * Whether this is an event server: it runs capture lobbies per event team and takes no quick
     * claims.
     */
    private readonly eventServer = false,
    /** How a server ban reaches every room. Without routes, as in tests, the room is alone. */
    private readonly serverBans?: ServerBanRoutes,
  ) {}

  readIngestTimings(reset: boolean): IngestTimingSnapshot {
    return this.timings.read(reset)
  }

  private localState(sessionId: string): SessionState {
    let held = this.local.get(sessionId)
    if (held === undefined) {
      held = { rate: [] }
      this.local.set(sessionId, held)
    }
    return held
  }

  /** A team's lobbies as last stored, after any change still being applied. */
  private captureRuns(team: TerritoryTeam): Promise<readonly CaptureRun[]> {
    let queued = this.captureQueues.get(team)
    if (queued === undefined) {
      queued = this.state.storage
        .get<readonly CaptureRun[]>(captureKey(team))
        .then((runs) => runs ?? [])
      this.queueCaptures(team, queued)
    }
    return queued
  }

  /** Make `runs` a team's lobbies; if they fail, as an unread team's do, they're read next time. */
  private queueCaptures(team: TerritoryTeam, runs: Promise<readonly CaptureRun[]>): void {
    this.captureQueues.set(team, runs)
    runs.catch(() => {
      if (this.captureQueues.get(team) === runs) this.captureQueues.delete(team)
    })
  }

  /**
   * The room's own bans. Bans stored before missing browser hashes were refused may hold an
   * undefined one, which is dropped here so it never matches a socket without a hash.
   */
  private readBans(): Promise<readonly StoredPresenceBan[]> {
    this.bans ??= this.state.storage
      .get<readonly StoredPresenceBan[]>(BANS_KEY)
      .then((bans) =>
        (bans ?? []).map((ban) => ({ ...ban, browsers: browserHashes(ban.browsers) })),
      )
    return this.bans
  }

  /**
   * Store the room's bans after `change`, drop every open session they now cover, and tell the
   * administrators connected. Changes run one after another, each on the last one's list.
   */
  private changeBans(
    change: (bans: readonly StoredPresenceBan[]) => readonly StoredPresenceBan[],
  ): void {
    const previous = this.readBans()
    const next = previous.then(async (bans) => {
      const updated = change(bans)
      if (updated === bans) return bans
      await this.state.storage.put(BANS_KEY, updated)
      for (const session of this.sessionsOpen())
        if (isBanned(updated, session.held)) this.close(session.socket, BANNED_CLOSE, BANNED_REASON)
      await this.sendBans(updated)
      return updated
    })
    // A failed write keeps the list as it was, so the next change starts from what is stored.
    this.bans = next.catch(() => previous)
    this.state.waitUntil(next)
  }

  /**
   * Store a server ban change, then have every room apply the server's bans. Each room reads them
   * from SQL, so no room needs this one's view.
   */
  private changeServerBans(change: () => Promise<void>): void {
    this.state.waitUntil(
      change()
        .then(() =>
          this.serverBans === undefined ? this.applyServerBans() : this.serverBans.spread(),
        )
        .catch((error) => console.error('presence server ban failed', error)),
    )
  }

  /** Record this room with its status shard once, so a server ban reaches it while it hibernates. */
  private registerRoom(): Promise<void> {
    if (this.serverBans === undefined) return Promise.resolve()
    this.registered ??= this.serverBans.register()
    const registered = this.registered
    registered.catch(() => {
      if (this.registered === registered) this.registered = null
    })
    return registered
  }

  /**
   * Once per instance, on its first connection, message or alarm: record the room, then close the
   * sessions it restored that a server ban already covers. A room woken after a deploy holds sockets
   * admitted before rooms were recorded, so no ban reached it until now.
   */
  private resume(): void {
    if (this.resumed || this.serverBans === undefined) return
    this.resumed = true
    this.state.waitUntil(
      this.registerRoom()
        .then(() => this.applyServerBans())
        .catch((error) => {
          this.resumed = false
          console.error('presence room resume failed', error)
        }),
    )
  }

  /**
   * Close every session the server's bans now cover, and send its administrators both lists. Fenced
   * against admission, so a session admitted on the list before the change is closed too.
   */
  async applyServerBans(): Promise<void> {
    const server = await this.sql.listServerBans()
    await this.sessions.revoke(() => {
      for (const { socket, held } of this.sessionsOpen())
        if (isBanned(server, held)) this.close(socket, BANNED_CLOSE, BANNED_REASON)
    })
    await this.sendBans(await this.readBans(), server)
  }

  /** The room's and the server's bans, to every connected administrator, or to `only`. */
  private async sendBans(
    room: readonly StoredPresenceBan[],
    server?: readonly StoredPresenceBan[],
    only?: LiveSession,
  ): Promise<void> {
    const admins = (only === undefined ? this.sessionsOpen() : [only]).filter((session) =>
      satisfiesScope(session.held.credentialScope, 'admin'),
    )
    if (admins.length === 0) return
    let serverBans = server
    try {
      serverBans ??= await this.sql.listServerBans()
    } catch (error) {
      // A list without the server's bans would show them lifted; the next change sends both.
      console.error('presence ban list failed', error)
      return
    }
    const event: PresenceServerEvent = {
      type: 'presence-bans',
      bans: [...listed(room, 'event'), ...listed(serverBans, 'server')],
    }
    for (const session of admins) this.send(session, event)
  }

  /**
   * Every open team's lobby members, and its private lobby members, each to their lobby's id
   * (`captureSessions`). A team whose lobbies can't be read keeps every session of it to itself
   * until they can.
   */
  private async captureLobbies(
    open: readonly LiveSession[],
  ): Promise<{ readonly lobbies: Map<string, string>; readonly coded: Map<string, string> }> {
    const teams = new Set(open.flatMap(({ held }) => (held.team === undefined ? [] : [held.team])))
    const read = await Promise.all(
      [...teams].map((team) =>
        this.captureRuns(team).then(
          (runs) => ({ team, runs }),
          () => ({ team, runs: null }),
        ),
      ),
    )
    const runs = read.flatMap(({ runs }) => runs ?? [])
    const lobbies = captureSessions(runs)
    const coded = privateCaptureSessions(runs)
    for (const { team, runs } of read)
      if (runs === null)
        for (const { held } of open)
          if (held.team === team) {
            lobbies.set(held.sessionId, `unknown:${held.sessionId}`)
            coded.set(held.sessionId, `unknown:${held.sessionId}`)
          }
    return { lobbies, coded }
  }

  /**
   * Apply one change to a team's lobbies, close those with no connected member, store them, and
   * send them to that team's sessions if changed.
   */
  private updateCapture(
    team: TerritoryTeam,
    change: (
      runs: readonly CaptureRun[],
      connected: ReadonlyMap<string, CaptureSeatOwner>,
    ) => readonly CaptureRun[],
  ): void {
    const previous = this.captureRuns(team)
    const next = previous.then(async (runs) => {
      // Only sessions still on this team count: one that switched team is gone from its lobbies,
      // and so is one whose tab has its capture lobby off.
      const readAt = Date.now()
      const connected = new Map(
        this.sessionsOpen()
          .filter(({ held }) => held.team === team && held.captureOff !== true)
          .map(({ held }) => {
            const { wplaceRttMs, wplaceRttAt = Number.NEGATIVE_INFINITY } = held
            // A stale round trip orders nothing, as though never measured.
            const fresh = wplaceRttMs !== undefined && readAt - wplaceRttAt <= LATENCY_FRESH_MS
            return [
              held.sessionId,
              {
                painter: held.painter.wplaceUserId,
                client: held.clientHash,
                readies: held.captureReady === true,
                spurs: held.captureSpur === true,
                steps: held.captureSteps === true,
                wide: held.captureWide === true,
                ...(fresh ? { wplaceRttMs } : {}),
              },
            ]
          }),
      )
      const updated = connectedCaptures(change(runs, connected), connected)
      if (updated === runs) return runs
      if (updated.length === 0) await this.state.storage.delete(captureKey(team))
      else await this.state.storage.put(captureKey(team), updated)
      for (const run of newlyStarted(runs, updated))
        console.info(JSON.stringify(captureStartLog(run)))
      // Whoever joined or left a lobby sees and is seen by different sessions from now on.
      const moved = regroupedSessions(captureSessions(runs), captureSessions(updated))
      for (const sessionId of moved) this.dirty.add(sessionId)
      if (moved.length > 0) this.armTick()
      const before = privateCaptureSessions(runs)
      const after = privateCaptureSessions(updated)
      // A draft made inside a private lobby stays there: leaving it drops the draft, which the
      // tab shares again once it changes.
      const leftPrivate = new Set(
        regroupedSessions(before, after).filter((sessionId) => before.has(sessionId)),
      )
      for (const { socket, held } of this.sessionsOpen())
        if (leftPrivate.has(held.sessionId) && held.draftRect !== null) {
          const { x, y, w, h } = held.draftRect
          socket.serializeAttachment({
            ...held,
            draftRect: null,
            draftPixels: 0,
            withheld: [x, y, w, h, held.draftPixels],
          } satisfies Attachment)
          this.localState(held.sessionId).mask = undefined
        }
      // One payload per kind of tab and private lobby: those in one also get it.
      const payloads = new Map<string, string>()
      const payloadFor = (held: Attachment) => {
        const wide = held.captureWide === true
        const key = `${wide}:${after.get(held.sessionId) ?? ''}`
        let payload = payloads.get(key)
        if (payload === undefined) {
          payload = JSON.stringify({
            type: 'capture-runs',
            runs: sentCaptures(updated, wide, held.sessionId),
          } satisfies PresenceServerEvent)
          payloads.set(key, payload)
        }
        return payload
      }
      // Recipients are read after the write: a session that switched team meanwhile has already
      // been sent its new team's lobbies and must not get these.
      for (const { socket, held } of this.sessionsOpen())
        if (held.team === team) this.sendEncoded(socket, payloadFor(held))
      return updated
    })
    // A failed write keeps the run as it was, so the next change starts from what is stored.
    this.queueCaptures(
      team,
      next.catch(() => previous),
    )
    this.state.waitUntil(next)
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  /** Open sessions, each attachment deserialized once. Hosts may clone it on every read. */
  private sessionsOpen(): LiveSession[] {
    const open: LiveSession[] = []
    for (const socket of this.state.getWebSockets('presence')) {
      if (socket.readyState !== 1) continue
      const held = attachmentOf(socket)
      if (held !== null && !held.closed) open.push({ socket, held })
    }
    return open
  }

  private peer(attachment: Attachment): PresencePeer {
    const mask = this.local.get(attachment.sessionId)?.mask
    return {
      sessionId: attachment.sessionId,
      ...(attachment.publisherId === undefined ? {} : { publisherId: attachment.publisherId }),
      painter: attachment.painter,
      viewport: attachment.viewport,
      ...(attachment.team === undefined ? {} : { team: attachment.team }),
      ...(attachment.quickClaims?.length
        ? { quickClaims: attachment.quickClaims.map(([x, y, w, h]) => ({ x, y, w, h })) }
        : {}),
      draft:
        attachment.draftRect === null
          ? null
          : {
              rect: attachment.draftRect,
              pixels: attachment.draftPixels,
              ...(mask === undefined ? {} : { mask }),
            },
    }
  }

  /**
   * The nearest `MAX_PRESENCE_PEERS` peers in `peers` that a subscriber's interest area reaches,
   * nearest first, ties by session ID, each as `sees` shows it to the subscriber (null: not at
   * all). A bounded insertion keeps the order a full stable sort would give without sorting every
   * candidate.
   */
  private relevant(
    subscriber: Attachment,
    peers: PeerGrid,
    sees: (peer: PresencePeer) => PresencePeer | null = (peer) => peer,
  ): PresencePeer[] {
    const viewport = subscriber.viewport
    if (viewport === null) return []
    const interest = padRect(viewport, PRESENCE_INTEREST_PADDING)
    const nearest: PresencePeer[] = []
    const distances: number[] = []
    for (const candidate of peers.near(interest)) {
      if (candidate.sessionId === subscriber.sessionId) continue
      // Only what the subscriber may see counts, toward reach and the cap alike.
      const peer = sees(candidate)
      if (peer === null) continue
      const other = peer.viewport
      const draft = peer.draft?.rect
      const quickClaims = peer.quickClaims ?? []
      if (
        !(other !== null && rectsIntersect(interest, other)) &&
        !(draft !== undefined && rectsIntersect(interest, draft)) &&
        !quickClaims.some((rect) => rectsIntersect(interest, rect))
      )
        continue
      let distance = other === null ? Number.POSITIVE_INFINITY : rectCentreDistance(viewport, other)
      if (draft !== undefined) distance = Math.min(distance, rectCentreDistance(viewport, draft))
      for (const rect of quickClaims)
        distance = Math.min(distance, rectCentreDistance(viewport, rect))
      let at = nearest.length
      while (at > 0) {
        const gap = distance - (distances[at - 1] ?? 0)
        if (
          gap > 0 ||
          (gap === 0 && peer.sessionId.localeCompare(nearest[at - 1]?.sessionId ?? '') >= 0)
        )
          break
        at--
      }
      if (at === MAX_PRESENCE_PEERS) continue
      nearest.splice(at, 0, peer)
      distances.splice(at, 0, distance)
      if (nearest.length > MAX_PRESENCE_PEERS) {
        nearest.pop()
        distances.pop()
      }
    }
    return nearest
  }

  private send({ socket, held }: LiveSession, event: PresenceServerEvent): void {
    try {
      const started = performance.now()
      if (
        (event.type === 'regions' || event.type === 'presence-ready') &&
        event.ownedRegionIds !== undefined
      ) {
        // Ownership may be read after a concurrent claim insert. Advertise only IDs and actors
        // present in this snapshot; the mutation's queued publication carries the newer claim.
        const actors = new Map(
          event.regions.map((region) => [region.id, region.claimant.wplaceUserId]),
        )
        const actor = held.painter.wplaceUserId
        event = {
          ...event,
          ownedRegionIds: event.ownedRegionIds.filter((id) => actors.get(id) === actor),
        }
      }
      const payload = JSON.stringify(event)
      this.timings.record(
        event.type === 'regions' ? 'claims' : 'presence',
        'serialize',
        performance.now() - started,
      )
      this.sendEncoded(socket, payload)
    } catch {
      this.close(socket, 1011, 'presence send failed')
    }
  }

  private sendEncoded(socket: LiveSocket, payload: string): void {
    try {
      socket.send(payload)
    } catch {
      this.close(socket, 1011, 'presence send failed')
    }
  }

  /**
   * Schedule a tick for a change, no sooner than `PRESENCE_TICK_MS` after the last tick started.
   * Counting from the start keeps a busy room on a 300 ms cadence: the update that arrives
   * while a tick runs does not add that tick's work to the next interval. A room idle for longer
   * than the interval ticks at once.
   */
  private armTick(): void {
    if (this.stopped || this.timer !== null) return
    this.timer = setTimeout(
      () => {
        this.timer = null
        this.state.waitUntil(this.tick())
      },
      Math.min(PRESENCE_TICK_MS, Math.max(0, this.tickStartedAt + PRESENCE_TICK_MS - Date.now())),
    )
  }

  private async armAlarm(open?: readonly LiveSession[]): Promise<void> {
    const alarm = await this.state.storage.getAlarm()
    // An event server publishes no claims, so their expiry never wakes it.
    const regionExpiry = this.eventServer
      ? undefined
      : await this.state.storage.get<RegionExpiry>('region-expiry')
    let expiresAt = regionExpiry?.at ?? Number.POSITIVE_INFINITY
    for (const { held } of open ?? this.sessionsOpen())
      expiresAt = Math.min(expiresAt, held.lastSeenAt + PRESENCE_STALE_MS)
    if (!Number.isFinite(expiresAt)) {
      if (alarm !== null) await this.state.storage.deleteAlarm()
      return
    }
    if (alarm === null || alarm <= Date.now() || expiresAt < alarm)
      await this.state.storage.setAlarm(expiresAt)
  }

  /** Expire idle sessions after hibernation and schedule the next stale sweep. */
  async alarm(): Promise<void> {
    this.resume()
    const expiry = await this.state.storage.get<RegionExpiry>('region-expiry')
    if (expiry?.at != null && expiry.at <= Date.now()) await this.publishRegions()
    await this.tick()
  }

  private async tick(): Promise<void> {
    this.tickStartedAt = Date.now()
    const queued = performance.now()
    await this.sessions.revoke(async () =>
      this.timings.timed('presence', 'total', async () => {
        this.timings.record('presence', 'queue', performance.now() - queued)
        const now = Date.now()
        let open: LiveSession[] = []
        for (const session of this.sessionsOpen()) {
          if (now - session.held.lastSeenAt >= PRESENCE_STALE_MS)
            this.close(session.socket, 1000, 'presence stale')
          else open.push(session)
        }
        const sent = (sessionId: string) => this.local.get(sessionId)?.sent
        const recovering = open.some(({ held }) => sent(held.sessionId) === undefined)
        const regions =
          !recovering || this.eventServer
            ? []
            : await this.timings.timed('claims', 'list', () =>
                this.sql.regions.listRegions(this.room.season, this.room.surface),
              )
        // A valid heartbeat/update has kept these sessions alive. Ownership always uses both keys,
        // including for administrators; connecting must never renew another painter's claims.
        // An event server keeps claims dormant, so it renews none.
        const due = new Set(
          open.filter(
            ({ held }) =>
              !this.eventServer &&
              !held.anonymous &&
              now - (held.renewedAt ?? 0) >= CLAIM_RENEW_INTERVAL_MS,
          ),
        )
        const renewed: LiveSession[] = []
        if (due.size > 0) {
          await this.timings.timed('claims', 'renew', () =>
            this.sql.regions.renewRegions(
              [...due].map(({ held }) => ({
                tokenHash: held.tokenHash,
                actorId: held.painter.wplaceUserId,
              })),
              now,
            ),
          )
          for (const { socket } of due) {
            // Updates may have landed during the reads above; stamp the attachment as it is now.
            const held = attachmentOf(socket)
            if (held === null || held.closed) continue
            socket.serializeAttachment({ ...held, renewedAt: now } satisfies Attachment)
            renewed.push({ socket, held })
          }
        }
        // Renewal and recovery replies share one committed owner list inside this revocation
        // fence. Do not retain it across ticks, where a credential transfer or expiry could
        // invalidate it.
        const owners =
          !this.eventServer &&
          (renewed.length > 0 ||
            open.some(({ held }) => !held.anonymous && sent(held.sessionId) === undefined))
            ? await this.timings.timed('claims', 'owners', () =>
                this.sql.regions.regionOwners(this.room.season, this.room.surface),
              )
            : undefined
        for (const session of renewed) {
          const ids = await this.ownedRegionIds(session.held, owners)
          // Claims on other surfaces renewed too, but this room's client tracks only its own.
          if (ids.length > 0)
            this.send(session, {
              type: 'claims-renewed',
              expiresAt: now + REGION_CLAIM_TTL_MS,
              ids,
            })
        }
        // The reads above let updates and closes land; select from the attachments as they are now.
        if (recovering || due.size > 0) open = this.sessionsOpen()
        // Each lobby's members, and each private one's, whose viewports and drafts may reach only
        // each other.
        const { lobbies, coded } = this.eventServer
          ? await this.captureLobbies(open)
          : { lobbies: new Map<string, string>(), coded: new Map<string, string>() }
        // Whoever moved in or out of one since the last tick, as when a team's lobbies can be
        // read again, sees and is seen by different sessions now.
        const regrouped = new Set([
          ...regroupedSessions(this.lobbySeen, lobbies),
          ...regroupedSessions(this.privateSeen, coded),
        ])
        for (const sessionId of regrouped) this.dirty.add(sessionId)
        this.lobbySeen = lobbies
        this.privateSeen = coded
        const lookupOnly = new Set(
          open.flatMap(({ held }) => (held.lookupOnly === true ? [held.sessionId] : [])),
        )
        // A lookup-only peer outside one's lobby shows only its quick claims, or nothing.
        const claimsOnly = new Map<string, PresencePeer | null>()
        const claimsOf = (peer: PresencePeer) => {
          let shown = claimsOnly.get(peer.sessionId)
          if (shown === undefined) {
            shown = peer.quickClaims === undefined ? null : { ...peer, viewport: null, draft: null }
            claimsOnly.set(peer.sessionId, shown)
          }
          return shown
        }
        const seen = (subscriber: Attachment) => (peer: PresencePeer) => {
          const lobby = lobbies.get(peer.sessionId)
          if (lobby !== undefined && lobby === lobbies.get(subscriber.sessionId)) return peer
          if (coded.has(peer.sessionId)) return null
          return lookupOnly.has(peer.sessionId) ? claimsOf(peer) : peer
        }
        const dirty = new Set(this.dirty)
        this.dirty.clear()
        const online = open.length
        // Everyone sees everyone in the room, teams included. Built on demand: a heartbeat-only
        // tick selects nobody.
        let grid: PeerGrid | undefined
        const gridFor = () => {
          grid ??= new PeerGrid(open.map(({ held }) => this.peer(held)))
          return grid
        }
        // Each view of a peer is encoded once per tick, however many subscribers it reaches.
        const encoded = new Map<PresencePeer, string>()
        const encode = (peer: PresencePeer) => {
          let json = encoded.get(peer)
          if (json === undefined) {
            json = JSON.stringify(peer)
            encoded.set(peer, json)
          }
          return json
        }
        for (const session of open) {
          const subscriber = session.held
          const local = this.localState(subscriber.sessionId)
          const previous = local.sent
          // Heartbeats only refresh liveness. Recovery, membership changes and dirty peer state
          // still recompute every recipient so moving viewports can discover previously unseen peers.
          if (previous !== undefined && dirty.size === 0 && local.onlineSent === online) continue
          const started = performance.now()
          const relevant = this.relevant(subscriber, gridFor(), seen(subscriber))
          this.timings.record('presence', 'select', performance.now() - started)
          const next = new Set(relevant.map((peer) => peer.sessionId))
          local.sent = next
          if (previous === undefined) {
            local.onlineSent = online
            this.send(session, {
              type: 'presence-ready',
              sessionId: subscriber.sessionId,
              online,
              peers: relevant,
              regions,
              ownedRegionIds: await this.ownedRegionIds(subscriber, owners),
              canWrite: subscriber.credentialScope !== 'read' && !subscriber.anonymous,
            })
            continue
          }
          // A subscriber that changed lobby may now see more or less of every peer it saw.
          const upsert = relevant.filter(
            (peer) =>
              regrouped.has(subscriber.sessionId) ||
              dirty.has(peer.sessionId) ||
              !previous.has(peer.sessionId),
          )
          const remove = [...previous].filter((id) => !next.has(id))
          const onlineChanged = local.onlineSent !== online
          local.onlineSent = online
          if (!upsert.length && !remove.length && !onlineChanged) continue
          const encoding = performance.now()
          // The bytes JSON.stringify gives the whole event, with every peer encoded only once.
          const payload = `{"type":"presence-delta","online":${online},"upsert":[${upsert.map(encode).join(',')}],"remove":${JSON.stringify(remove)}}`
          this.timings.record('presence', 'serialize', performance.now() - encoding)
          this.sendEncoded(session.socket, payload)
        }
        await this.armAlarm(open)
      }),
    )
  }

  private drop(socket: LiveSocket): void {
    const attachment = attachmentOf(socket)
    if (attachment === null) return
    socket.serializeAttachment({ ...attachment, closed: true } satisfies Attachment)
    this.local.delete(attachment.sessionId)
    this.dirty.add(attachment.sessionId)
    this.armTick()
    if (attachment.team !== undefined) this.leaveCaptures(attachment.team, attachment.sessionId)
  }

  /**
   * Take a closed or departed session out of its team's lobbies, unless its countdown holds it
   * there. A replacement already connected from the same browser takes its place first, so a
   * socket that closes after its painter reconnected never costs them the place.
   */
  private leaveCaptures(team: TerritoryTeam, sessionId: string): void {
    this.updateCapture(team, (runs, connected) => {
      const handed = reseatCaptures(runs, connected)
      return leaveCaptures(handed, sessionId, Date.now()) ?? handed
    })
  }

  /** This painter's usage key: a hash of their Wplace id with this room's own salt. */
  private async usageKey(painter: WplaceUserId): Promise<string> {
    this.usageSalt ??= this.state.storage.transaction(async (storage) => {
      const stored = await storage.get<string>(USAGE_SALT_KEY)
      if (stored !== undefined) return stored
      const salt = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('')
      await storage.put(USAGE_SALT_KEY, salt)
      return salt
    })
    return `${USAGE_PAINTER_PREFIX}${await hashToken(`${await this.usageSalt}\u0000${painter}`)}`
  }

  /**
   * Count a painter once, and with `autoPaint` among those whose tab clicked Paint at a slot for
   * them; their record as it now stands. Logs the totals whenever they change.
   */
  private async countPainter(painter: WplaceUserId, autoPaint = false): Promise<UsagePainter> {
    const key = await this.usageKey(painter)
    const { record, totals } = await this.state.storage.transaction(async (storage) => {
      const before = await storage.get<UsagePainter>(key)
      const flagged = autoPaint && before?.autoPaint !== true
      if (before !== undefined && !flagged) return { record: before, totals: null }
      const was = (await storage.get<UsageTotals>(USAGE_TOTALS_KEY)) ?? {
        painters: 0,
        autoPaint: 0,
      }
      const totals: UsageTotals = {
        painters: was.painters + (before === undefined ? 1 : 0),
        autoPaint: was.autoPaint + (flagged ? 1 : 0),
      }
      const record: UsagePainter = autoPaint || before?.autoPaint ? { autoPaint: true } : {}
      await storage.put(key, record)
      await storage.put(USAGE_TOTALS_KEY, totals)
      return { record, totals }
    })
    if (totals !== null) console.info(JSON.stringify({ event: 'caelestis-usage', ...totals }))
    return record
  }

  /**
   * A tab clicked Paint at a slot for its painter: record it, and close each of that browser's and
   * that painter's sessions on a client that could, which takes them out of their lobbies. Both are
   * refused on such a client until they update, so reconnecting the server under a new browser id
   * changes nothing. The painter's id is only the client's claim, so someone naming another painter
   * can at most make that painter update, which costs them nothing they should keep.
   */
  private async refuseAutoPaint({ painter, clientHash }: Attachment): Promise<void> {
    await this.state.storage.put(autoPaintKey(clientHash), true)
    await this.countPainter(painter.wplaceUserId, true)
    for (const { socket, held } of this.sessionsOpen()) {
      const same =
        held.clientHash === clientHash || held.painter.wplaceUserId === painter.wplaceUserId
      if (same && !handPaints(held.clientVersion))
        this.close(socket, MISMATCH_CLOSE, MISMATCH_REASON)
    }
  }

  private close(socket: LiveSocket, code: number, reason: string): void {
    this.drop(socket)
    try {
      socket.close(code, reason)
    } catch {
      console.error('presence socket close failed')
    }
  }

  /** Admit one presence connection within the room's capacity and its credential's rights. */
  async connect(connection: PresenceConnection): Promise<Response> {
    const { season, surface, painter, tokenHash, clientHash, credentialScope, anonymous } =
      connection
    let capacity = false
    let mismatch = false
    let banned = false
    let regions: readonly RegionClaim[] = []
    this.resume()
    const pair = await this.sessions.attach(
      async () => {
        const open = this.sessionsOpen()
        capacity =
          open.length >= MAX_PRESENCE_SUBSCRIBERS ||
          open.filter(({ held }) => held.clientHash === clientHash).length >=
            MAX_PRESENCE_SUBSCRIBERS_PER_CLIENT
        if (capacity) return false
        // Before the server's bans are read, so a server ban stored after it finds this room.
        await this.registerRoom()
        banned =
          isBanned(await this.readBans(), connection) ||
          isBanned(await this.sql.listServerBans(), connection)
        if (banned) return false
        if (connection.revocable) {
          // Before the credential check, so a revocation that lands after it finds this room.
          await this.routeRevocation(tokenHash)
          const token = await this.sql.readAccessToken(tokenHash)
          if (token === null || token.scope !== credentialScope) return false
        }
        // An event server neither renews nor shows the claims stored before it became one.
        if (this.eventServer) {
          const usage = await this.countPainter(painter.wplaceUserId)
          // A browser or painter whose tab clicked Paint for them is refused until they update.
          mismatch =
            !handPaints(connection.clientVersion) &&
            (usage.autoPaint === true ||
              (await this.state.storage.get<true>(autoPaintKey(clientHash))) === true)
          return !mismatch
        }
        if (!anonymous)
          await this.sql.regions.renewRegions(
            [{ tokenHash, actorId: painter.wplaceUserId }],
            Date.now(),
          )
        // Share the fence with region publication so ready cannot arrive after a newer regions event.
        regions = await this.sql.regions.listRegions(season, surface)
        await this.rememberRegionExpiry(regions)
        return true
      },
      async () => {
        const sessionId = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('')
        const attachment: Attachment = {
          ...connection,
          sessionId,
          viewport: null,
          draftRect: null,
          draftPixels: 0,
          lastSeenAt: Date.now(),
          renewedAt: Date.now(),
        }
        const pair = this.state.connect(attachment)
        // A ban stored after admission found no socket to close; awaiting the list waits it out.
        if (isBanned(await this.readBans(), attachment)) {
          this.close(pair.server, BANNED_CLOSE, BANNED_REASON)
          return pair
        }
        const open = this.sessionsOpen()
        // A new session has no viewport, so it sees no peers until its first update.
        const local = this.localState(sessionId)
        local.sent = new Set()
        local.onlineSent = open.length
        this.send(
          { socket: pair.server, held: attachment },
          {
            type: 'presence-ready',
            sessionId,
            online: open.length,
            peers: [],
            regions,
            ownedRegionIds: await this.ownedRegionIds(attachment),
            canWrite: credentialScope !== 'read' && !anonymous,
          },
        )
        // An administrator sees who is banned from the start.
        if (satisfiesScope(credentialScope, 'admin'))
          await this.sendBans(await this.readBans(), undefined, {
            socket: pair.server,
            held: attachment,
          })
        // Capture lobbies reach the session once it reports its team.
        this.dirty.add(sessionId)
        this.armTick()
        await this.armAlarm(open)
        return pair
      },
    )
    if (capacity)
      return new Response('Presence subscriber limit reached', {
        status: 503,
        headers: { 'Retry-After': '30' },
      })
    if (mismatch) return new Response(MISMATCH_REASON, { status: 409 })
    if (banned) return new Response('Banned from this server', { status: 403 })
    if (pair === null) return new Response('Credential revoked', { status: 401 })
    // The HTTP boundary admits only clients that offered this protocol.
    return this.state.upgradeResponse(
      pair.client,
      new Headers({ 'sec-websocket-protocol': PRESENCE_PROTOCOL_V1 }),
    )
  }

  webSocketMessage(socket: LiveSocket, message: string | ArrayBuffer): void {
    this.resume()
    const attachment = attachmentOf(socket)
    if (attachment === null) {
      this.close(socket, 1011, 'presence session lost')
      return
    }
    if (attachment.closed) return
    const now = Date.now()
    const local = this.localState(attachment.sessionId)
    const rate = local.rate.filter((at) => now - at < 1_000)
    rate.push(now)
    local.rate = rate
    if (rate.length > MAX_PRESENCE_MESSAGES_PER_SECOND) {
      this.close(socket, 1008, 'presence rate limit')
      return
    }
    if (typeof message !== 'string') {
      this.close(socket, 1003, 'presence requires text messages')
      return
    }
    if (message.length > MAX_PRESENCE_MESSAGE_CODE_UNITS) {
      this.close(socket, 1009, 'presence message too large')
      return
    }
    let event: Schema.Schema.Type<typeof PresenceClientEvent>
    try {
      event = Schema.decodeUnknownSync(PresenceClientEvent)(JSON.parse(message))
    } catch {
      return
    }
    if (event.type === 'presence-heartbeat') {
      socket.serializeAttachment({ ...attachment, lastSeenAt: now } satisfies Attachment)
      this.armTick()
      return
    }
    if (event.type === 'presence-ban' || event.type === 'presence-unban') {
      if (!satisfiesScope(attachment.credentialScope, 'admin')) return
      // A client before scopes bans from the room, as it did then.
      const scope = event.scope ?? 'event'
      if (event.type === 'presence-unban') {
        const { wplaceUserId } = event
        if (scope === 'server') this.changeServerBans(() => this.sql.deleteServerBan(wplaceUserId))
        else
          this.changeBans((bans) =>
            bans.some((ban) => ban.wplaceUserId === wplaceUserId)
              ? bans.filter((ban) => ban.wplaceUserId !== wplaceUserId)
              : bans,
          )
        return
      }
      // Never oneself, by this session, another of one's own accounts, or one's own browser.
      const target = this.sessionsOpen().find(({ held }) => held.sessionId === event.sessionId)
      if (
        target === undefined ||
        target.held.painter.wplaceUserId === attachment.painter.wplaceUserId ||
        (target.held.browserHash !== undefined &&
          target.held.browserHash === attachment.browserHash)
      )
        return
      const id = target.held.painter.wplaceUserId
      if (scope === 'server') {
        const { painter, browserHash } = target.held
        this.changeServerBans(() =>
          this.sql.addServerBan({
            wplaceUserId: id,
            displayName: painter.displayName,
            at: Date.now(),
            ...(browserHash === undefined ? {} : { browserHash }),
          }),
        )
      } else
        this.changeBans((bans) => {
          const held = bans.find((ban) => ban.wplaceUserId === id)
          return [...bans.filter((other) => other !== held), banOf(held, target.held)]
        })
      return
    }
    // Capture runs and their clock sync exist only on an event server.
    if (!this.eventServer && event.type !== 'presence-update') return
    if (event.type === 'clock') {
      this.send({ socket, held: attachment }, { type: 'clock', sent: event.sent, at: Date.now() })
      return
    }
    if (attachment.credentialScope === 'read') return
    if (event.type === 'capture-timing') {
      void this.refuseAutoPaint(attachment)
      return
    }
    if (event.type === 'capture-rtt') {
      // Kept on the socket, replacing the last, for a host ordering their lobby by latency.
      if (now - (local.rttAt ?? -Infinity) < CAPTURE_RTT_GAP_MS) return
      local.rttAt = now
      const { wplaceRttMs } = event
      socket.serializeAttachment({
        ...attachment,
        wplaceRttMs,
        wplaceRttAt: now,
      } satisfies Attachment)
      return
    }
    if (event.type === 'latency-report') {
      // Logged for reading how painters' latency to Wplace spreads; never stored.
      if (now - (local.latencyAt ?? -Infinity) < LATENCY_REPORT_GAP_MS) return
      local.latencyAt = now
      const { team = null, painter } = attachment
      const { wplaceRttMs, rttSamples, paints } = event
      console.info(
        JSON.stringify({
          event: 'wplace-latency',
          team,
          name: painter.displayName,
          userId: painter.wplaceUserId,
          wplaceRttMs,
          rttSamples,
          paints,
        }),
      )
      return
    }
    if (event.type !== 'presence-update') {
      const { team } = attachment
      if (team === undefined) return
      const actor = {
        sessionId: attachment.sessionId,
        painter: attachment.painter,
        scope: attachment.credentialScope,
        team,
        client: attachment.clientHash,
        readies: attachment.captureReady === true,
      }
      this.updateCapture(team, (runs, connected) =>
        applyCaptureEvent(runs, event, actor, Date.now(), uuidV7, connected),
      )
      return
    }
    // Anonymous sessions are read scope, so the early return above keeps their quick claims out.
    // An event server takes no claims at all.
    const quickClaims = this.eventServer ? undefined : event.quickClaims
    const team = this.eventServer ? (event.team ?? attachment.team) : undefined
    const { surface } = this.room
    const viewport =
      event.viewport === undefined
        ? attachment.viewport
        : event.viewport === null
          ? null
          : quantiseRect(event.viewport)
    const sent =
      event.draft === undefined
        ? undefined
        : event.draft === null
          ? null
          : quantisedDraft(event.draft)
    // The draft withheld on leaving a private lobby stays withheld until another replaces it. Its
    // mask is not kept, so a new draft of the same rect and pixel count stays withheld too.
    const { withheld } = attachment
    const kept =
      sent != null &&
      withheld !== undefined &&
      sameRect(sent.rect, { x: withheld[0], y: withheld[1], w: withheld[2], h: withheld[3] }) &&
      sent.pixels === withheld[4]
    const draft = kept ? null : sent
    if (
      (event.viewport != null && !presenceRectWithinSurface(event.viewport, surface)) ||
      (event.draft != null && !presenceRectWithinSurface(event.draft.rect, surface)) ||
      (viewport !== null && !presenceRectWithinSurface(viewport, surface)) ||
      (draft != null && !presenceRectWithinSurface(draft.rect, surface)) ||
      quickClaims?.some((rect) => !presenceRectWithinSurface(rect, surface))
    )
      return
    if (draft !== undefined) local.mask = draft?.mask
    const updated = {
      ...attachment,
      viewport,
      draftRect: draft === undefined ? attachment.draftRect : (draft?.rect ?? null),
      draftPixels: draft === undefined ? attachment.draftPixels : (draft?.pixels ?? 0),
      ...(sent !== undefined && !kept ? { withheld: undefined } : {}),
      ...(event.lookupOnly === undefined
        ? {}
        : { lookupOnly: event.lookupOnly ? (true as const) : undefined }),
      ...(quickClaims === undefined
        ? {}
        : { quickClaims: quickClaims.map(({ x, y, w, h }) => [x, y, w, h] as const) }),
      ...(team === undefined ? {} : { team }),
      // Set before the reseat below, so a tab with its lobby off takes no place over, and one that
      // takes a place over knows it has the button and whether it reads a spur and a countdown's
      // steps.
      ...(this.eventServer && event.captureLobby !== undefined
        ? { captureOff: event.captureLobby ? undefined : (true as const) }
        : {}),
      ...(this.eventServer && event.captureReady === true ? { captureReady: true as const } : {}),
      ...(this.eventServer && event.captureSpur === true ? { captureSpur: true as const } : {}),
      ...(this.eventServer && event.captureSteps === true ? { captureSteps: true as const } : {}),
      ...(this.eventServer && event.captureWide === true ? { captureWide: true as const } : {}),
      lastSeenAt: now,
    } satisfies Attachment
    socket.serializeAttachment(updated)
    if (team !== undefined && team !== attachment.team) {
      // A new team: leave the old team's lobby, see the new one's.
      const left = attachment.team
      if (left !== undefined) this.leaveCaptures(left, attachment.sessionId)
      // A painter back on a new socket takes their place again, should their old one be gone.
      this.updateCapture(team, (runs) => runs)
      void this.captureRuns(team).then((runs) => {
        // The read can finish after the session closed or switched again; then it is not theirs.
        if (socket.readyState !== 1) return
        const held = attachmentOf(socket)
        if (held === null || held.closed || held.team !== team) return
        const runsFor = sentCaptures(runs, held.captureWide === true, held.sessionId)
        this.send({ socket, held }, { type: 'capture-runs', runs: runsFor })
      })
    } else if (updated.team !== undefined && updated.captureOff !== attachment.captureOff)
      // Switched off, its places count as gone; switched back on, it takes them again.
      this.updateCapture(updated.team, (runs) => runs)
    this.dirty.add(attachment.sessionId)
    this.armTick()
  }

  webSocketClose(socket: LiveSocket, code: number, reason: string, _wasClean: boolean): void {
    this.close(socket, code, reason)
  }
  webSocketError(socket: LiveSocket): void {
    this.close(socket, 1011, 'presence socket error')
  }

  /** Count open sockets, including hibernated sessions, without scheduling or sending updates. */
  async online(): Promise<number> {
    return this.sessionsOpen().length
  }

  /** The open sessions admission counts against the room's capacity. */
  occupants(): readonly Omit<PresenceConnection, 'browserHash'>[] {
    return this.sessionsOpen().map(({ held }) => held)
  }

  /** Reload committed claims and deliver the surface's authoritative region list. */
  async publishRegions(): Promise<void> {
    if (this.eventServer) return
    const { season, surface } = this.room
    const queued = performance.now()
    await this.sessions.revoke(async () =>
      this.timings.timed('claims', 'total', async () => {
        this.timings.record('claims', 'queue', performance.now() - queued)
        const regions = await this.timings.timed('claims', 'list', () =>
          this.sql.regions.listRegions(season, surface),
        )
        await this.rememberRegionExpiry(regions)
        const owners = await this.timings.timed('claims', 'owners', () =>
          this.sql.regions.regionOwners(season, surface),
        )
        const started = performance.now()
        const snapshot = JSON.stringify(regions)
        if (snapshot !== this.regionSnapshot) {
          this.regionSnapshot = snapshot
          this.regionVersion++
        }
        const grouped = new Map<string, Map<number, string[]>>()
        const actorsInSnapshot = new Map(
          regions.map((region) => [region.id, region.claimant.wplaceUserId]),
        )
        for (const owner of owners) {
          if (actorsInSnapshot.get(owner.id) !== owner.actorId) continue
          let actors = grouped.get(owner.tokenHash)
          if (actors === undefined) {
            actors = new Map()
            grouped.set(owner.tokenHash, actors)
          }
          let ids = actors.get(owner.actorId)
          if (ids === undefined) {
            ids = []
            actors.set(owner.actorId, ids)
          }
          ids.push(owner.id)
        }
        // SQL row order is unspecified; equivalent ownership sets must share a cache key.
        for (const actors of grouped.values()) for (const ids of actors.values()) ids.sort()
        const prefix = `{"type":"regions","regions":${snapshot},"ownedRegionIds":`
        this.timings.record('claims', 'serialize', performance.now() - started)
        const open = this.sessionsOpen()
        for (const session of open) {
          const attachment = session.held
          const started = performance.now()
          const owned = JSON.stringify(
            attachment.anonymous
              ? []
              : (grouped.get(attachment.tokenHash)?.get(attachment.painter.wplaceUserId) ?? []),
          )
          const local = this.localState(attachment.sessionId)
          const previous = local.claimsSent
          this.timings.record('claims', 'serialize', performance.now() - started)
          // Ownership can change without changing public geometry. Compare both, inside the
          // revocation fence, and forget delivery state on disconnect or hibernation recovery.
          if (previous?.version === this.regionVersion && previous.owned === owned) continue
          local.claimsSent = { version: this.regionVersion, owned }
          this.sendEncoded(session.socket, `${prefix}${owned}}`)
        }
        await this.armAlarm(open)
      }),
    )
  }

  private async ownedRegionIds(
    attachment: Attachment,
    recoveredOwners?: readonly RegionOwner[],
  ): Promise<readonly string[]> {
    if (attachment.anonymous || this.eventServer) return []
    const owners =
      recoveredOwners ??
      (await this.timings.timed('claims', 'owners', () =>
        this.sql.regions.regionOwners(this.room.season, this.room.surface),
      ))
    return ownedRegionIds(owners, {
      tokenHash: attachment.tokenHash,
      actorId: attachment.painter.wplaceUserId,
    })
  }

  private async rememberRegionExpiry(regions: readonly RegionClaim[]): Promise<void> {
    // A loop rather than a spread: the region list is unbounded and V8 caps call arguments.
    let at = Number.POSITIVE_INFINITY
    for (const region of regions)
      if (region.expiresAt !== undefined && region.expiresAt < at) at = region.expiresAt
    await this.state.storage.put('region-expiry', {
      ...this.room,
      at: Number.isFinite(at) ? at : null,
    } satisfies RegionExpiry)
  }

  /** Fence revocation against the second D1 credential check and socket acceptance. */
  async closeCredential(tokenHash: string): Promise<void> {
    await this.sessions.revoke(() => {
      for (const { socket, held } of this.sessionsOpen())
        if (held.tokenHash === tokenHash) this.close(socket, 1008, 'credential revoked')
    })
  }
}
