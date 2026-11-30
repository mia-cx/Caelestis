<script lang="ts">
  import {
    CAPTURE_LEAD_STEP_MS,
    CAPTURE_STAGGER_STEP_MS,
    MAX_CAPTURE_ANCHOR_INSET,
    MAX_CAPTURE_LEAD_MS,
    MAX_CAPTURE_STAGGER_MS,
    MIN_CAPTURE_ANCHOR_INSET,
    MIN_CAPTURE_LEAD_MS,
    MIN_CAPTURE_STAGGER_MS,
    normaliseCaptureCode,
    type CapturePlanMode,
  } from '@caelestis/shared'
  import { tick } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { anchorPopover } from '../foundations/popover.js'
  import Toggle from '../foundations/Toggle.svelte'
  import type { CaptureProposal, CaptureRunIntent, CaptureRunMember, CaptureRunModel, CaptureRunWatcher } from './model.js'

  let { model, onIntent }: { model: CaptureRunModel; onIntent: (intent: CaptureRunIntent) => void } =
    $props()

  /** A leg for every painter, or the fewest legs with the other painters in reserve. */
  const DISTRIBUTIONS = [
    { id: 'even', label: 'Even' },
    { id: 'reserve', label: 'Reserve' },
  ] as const

  /** How proposals trade ground for defence, with the hint shown under the choice. */
  const PLANS = [
    { id: 'max-capture', label: 'Max capture', hint: 'Encloses the most ground.' },
    { id: 'balanced', label: 'Balanced', hint: 'Less ground, harder to win back.' },
    { id: 'safe', label: 'Safe', hint: 'Pillars, so one cut costs one section.' },
  ] as const satisfies readonly { id: CapturePlanMode; label: string; hint: string }[]
  const plan = $derived(PLANS.find(({ id }) => id === model.planMode) ?? PLANS[1])

  /** Whole seconds left at which the countdown is announced; it stays silent in between. */
  const ANNOUNCED_SECONDS = [1, 2, 3, 5, 10] as const

  const gathering = $derived(model.phase === 'gathering')
  const listing = $derived(model.phase === 'list')
  /** Lobbies to join on every server; those counting down are listed to watch, but aren't open. */
  const open = $derived(
    model.servers.reduce((sum, { lobbies }) => sum + lobbies.filter((lobby) => !lobby.started).length, 0),
  )
  const painters = (n: number): string => `${n} ${n === 1 ? 'painter' : 'painters'}`
  const needs = (n: number): string => `Needs ${n} more ${n === 1 ? 'painter' : 'painters'}`
  const over = (n: number): string => `Too long: ${n.toLocaleString()} ${n === 1 ? 'pixel' : 'pixels'} over`
  /** Whether Lock in takes a proposal: planned for what is on screen, and every check passes. */
  const lockable = (proposal: CaptureProposal): boolean =>
    !proposal.planning &&
    proposal.needs === 0 &&
    proposal.refused === 0 &&
    proposal.over === 0 &&
    !proposal.spread &&
    proposal.gained > 0
  const refused = (n: number): string =>
    n === 1 ? "1 pixel won't touch your territory" : `${n.toLocaleString()} pixels won't touch your territory`
  /**
   * What a member's row says under their name, e.g. "Host · Closes wall · Ready". Each part stays
   * whole: a narrow row wraps between them rather than hiding Ready.
   */
  const roles = (member: CaptureRunMember): string[] =>
    [
      member.hosts ? 'Host' : '',
      member.vacant
        ? 'Left'
        : member.waiting
          ? 'Waiting'
          : member.closes
            ? 'Closes wall'
            : member.reserve
              ? 'Reserve'
              : '',
      member.ready === 'ready'
        ? 'Ready'
        : member.ready === 'no-button' && model.waitForReady
          ? 'No Ready button'
          : '',
      // The round trip the lobby was last ordered by.
      member.latencyMs !== null && !member.vacant ? `${member.latencyMs.toLocaleString()} ms` : '',
    ].filter(Boolean)
  /** This painter's Ready, while they paint at a slot and their tab's lobby has Ready; else null. */
  const myReady = $derived.by(() => {
    const ready = model.members.find((member) => member.me)?.ready
    return ready === 'ready' || ready === 'unready' ? ready === 'ready' : null
  })
  /** Rows of members in their place; an empty place or a waiting member has no seat to change. */
  const seated = (member: CaptureRunMember): boolean => !member.vacant && !member.waiting
  /** The rows the host can move; the closer's place is fixed. */
  const movable = $derived(model.members.filter((member) => !member.closes && seated(member)))
  /** Order by latency orders the painters with a leg, and only shows with two or more of them. */
  const latencyOrdered = $derived(
    model.canRun && gathering && movable.filter((member) => !member.guard && !member.reserve).length > 1,
  )
  const counting = $derived(model.phase === 'countdown')
  /** Rows the host orders: seated, and not the closer, whose place is fixed. */
  const ordered = (member: CaptureRunMember): boolean => model.canRun && gathering && !member.closes && seated(member)
  const watching = $derived(model.watchers.some((watcher) => watcher.me))
  /** This painter can step back to watch, except mid-countdown and as the last painter left. */
  /** Someone else still paints besides any one painter: nobody leaves the lobby without painters. */
  const othersPaint = $derived(model.members.filter((member) => !member.vacant).length > 1)
  const canWatch = $derived(!counting && othersPaint)
  /** Whoever runs the lobby acts on anyone else in it from their row, except mid-countdown. */
  const actsOn = (row: { readonly me: boolean }): boolean => model.canRun && !counting && !row.me
  /** Those waiting for the next lock-in, whom whoever runs the lobby can switch into a place. */
  const switchable = $derived(model.canRun && gathering && model.locked ? model.members.filter((member) => member.waiting) : [])

  /**
   * A menu choice: an intent, or none for Switch with…, which lists those waiting instead. Its key
   * names what it does, or in that list whom it switches in, so its button keeps to it.
   */
  interface MenuAction {
    readonly key: string
    readonly label: string
    readonly intent?: CaptureRunIntent
  }
  /** Switching in a waiting painter, keyed by them: their own choice, in the list or straight from the actions. */
  const switchTo = (member: CaptureRunMember, waiting: CaptureRunMember): MenuAction => ({
    key: waiting.id,
    label: waiting.name,
    intent: { type: 'switch', id: member.id, waiting: waiting.id },
  })
  /** Whether a row is a place whoever runs the lobby can switch a waiting painter into. */
  const switchesIn = (member: CaptureRunMember): boolean => actsOn(member) && !member.waiting && switchable.length > 0
  /**
   * A place's switch: straight to the one painter waiting, or a choice between several. The straight
   * one is that painter's, so it never passes to whoever waits once they're gone.
   */
  const switchActions = (member: CaptureRunMember): MenuAction[] => {
    if (!switchesIn(member)) return []
    const [only] = switchable
    if (switchable.length === 1 && only !== undefined) {
      const straight = switchTo(member, only)
      return [{ ...straight, label: `Switch with ${straight.label}` }]
    }
    return [{ key: 'switch', label: 'Switch with…' }]
  }
  const act = (intent: CaptureRunIntent & { readonly id: string }, label: string): MenuAction => ({ key: intent.type, label, intent })
  /**
   * Whoever runs the lobby gives themselves the closing leg from their own row. Watching, leaving
   * and Take host have their own buttons.
   */
  const ownActions = (member: CaptureRunMember): MenuAction[] =>
    model.canRun && !counting && member.me && ordered(member) ? [act({ type: 'closer', id: member.id }, 'Give closing leg')] : []
  /** What whoever runs the lobby can do to a member: their seat, hosting, watching, or out. A place left empty can only be filled. */
  const memberActions = (member: CaptureRunMember): MenuAction[] =>
    member.me ? ownActions(member)
    : !actsOn(member) ? []
    : member.vacant ? switchActions(member)
    : [
        ...switchActions(member),
        ...(ordered(member) ? [act({ type: 'closer', id: member.id }, 'Give closing leg')] : []),
        ...(member.hosts ? [] : [act({ type: 'make-host', id: member.id }, 'Make host')]),
        ...(othersPaint ? [act({ type: 'sideline', id: member.id }, 'Move to watching')] : []),
        act({ type: 'kick', id: member.id }, 'Kick'),
      ]
  const watcherActions = (watcher: CaptureRunWatcher): MenuAction[] => (actsOn(watcher) ? [act({ type: 'kick', id: watcher.id }, 'Kick')] : [])
  /**
   * A row by its section and id: a painter who stepped back to watch after a lock-in has a watcher
   * row and the place they left under the same id.
   */
  interface RowKey {
    readonly section: 'members' | 'watchers'
    readonly id: string
  }
  /** The menu shows a row's actions, or after Switch with…, those waiting to switch in. */
  let picking = $state(false)
  /** A row's menu, as the lobby stands now: its name, and its choices; none once nobody can act on it. */
  const rowMenu = (key: RowKey | null): { readonly name: string; readonly actions: readonly MenuAction[] } | null => {
    const member = key?.section === 'members' ? model.members.find((row) => row.id === key.id) : undefined
    const watcher = key?.section === 'watchers' ? model.watchers.find((row) => row.id === key.id) : undefined
    const row = member ?? watcher
    // The list of those waiting lasts only while the place still offers its switch.
    const actions =
      member !== undefined && picking ? (switchesIn(member) ? switchable.map((waiting) => switchTo(member, waiting)) : [])
      : member !== undefined ? memberActions(member)
      : watcher !== undefined ? watcherActions(watcher)
      : []
    return row === undefined || actions.length === 0 ? null : { name: row.name, actions }
  }

  /** One menu serves every row: it shows the actions of the row whose button opened it. */
  const menuId = $props.id()
  let menu: HTMLDivElement
  let menuTrigger: HTMLButtonElement | null = null
  let menuFor = $state<RowKey | null>(null)
  let menuOpen = $state(false)
  const shownMenu = $derived(rowMenu(menuFor))
  const menuOpenFor = (key: RowKey): boolean =>
    menuOpen && menuFor?.section === key.section && menuFor.id === key.id
  let stopAnchor = (): void => {}
  const closeMenu = (restoreFocus = false): void => {
    if (menuOpen) menu.hidePopover()
    if (restoreFocus) menuTrigger?.focus()
  }
  let bar: HTMLButtonElement
  // A choice can take its row's menu button away, as Give closing leg on one's own row does once
  // the lobby updates. Focus then goes to the bar, unless the painter has moved it on.
  $effect(() => {
    void model
    if (menuTrigger === null || menuTrigger.isConnected) return
    menuTrigger = null
    if (document.activeElement === null || document.activeElement === document.body) bar.focus()
  })
  /** The choice that has focus, by key, so the menu knows when the lobby takes it away. */
  let focused = $state<string | null>(null)
  // A row that leaves, or that nobody can act on any more, takes its open menu with it. So does a
  // choice that had focus, back to its row, so Enter never acts on whoever took its place.
  $effect(() => {
    if (!menuOpen) return
    const gone = focused !== null && !(shownMenu?.actions.some(({ key }) => key === focused) ?? false)
    if (shownMenu === null || gone) closeMenu(gone)
  })
  const toggleMenu = async (key: RowKey, trigger: HTMLButtonElement): Promise<void> => {
    if (menuOpenFor(key)) return closeMenu(true)
    menuFor = key
    menuTrigger = trigger
    picking = false
    await tick()
    if (!menuOpen) menu.showPopover()
    stopAnchor()
    stopAnchor = anchorPopover(menu, { anchor: () => trigger.getBoundingClientRect(), align: 'end', gap: 4 }).stop
    menu.querySelector<HTMLButtonElement>('button')?.focus()
  }
  const choose = async ({ intent }: MenuAction): Promise<void> => {
    if (intent !== undefined) {
      closeMenu(true)
      return onIntent(intent)
    }
    // The same menu lists who to switch in, first one focused, as the menu opened. Switch with…
    // goes with it, as a choice the list replaces rather than one the lobby took away.
    focused = null
    picking = true
    await tick()
    menu.querySelector<HTMLButtonElement>('button')?.focus()
  }
  const menuKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu(true)
      return
    }
    if (event.key === 'Tab') return closeMenu(true)
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.findIndex((button) => button === event.target)
    const next =
      event.key === 'ArrowDown' ? (index + 1) % buttons.length
      : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
      : null
    if (next === null) return
    event.preventDefault()
    buttons[next]?.focus()
  }
  const ordinal = new Intl.PluralRules('en', { type: 'ordinal' })
  const SUFFIX: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'st', two: 'nd', few: 'rd' }
  const nth = (n: number): string => `${n}${SUFFIX[ordinal.select(n)] ?? 'th'}`

  /** This painter's slot, or the first painter's for everyone else, while counting down. */
  const mine = $derived(model.mySlotAt !== null)
  const deadline = $derived(counting ? (model.mySlotAt ?? model.startsAt) : null)

  /** The frame clock, in `performance.now()` time; it only ticks while a deadline is set. */
  let now = $state(performance.now())
  $effect(() => {
    if (deadline === null) return
    now = performance.now()
    let frame = requestAnimationFrame(function tick(at) {
      now = at
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  })
  const left = $derived(deadline === null ? 0 : Math.max(0, deadline - now))

  const pad = (n: number, width: number): string => String(n).padStart(width, '0')
  /** `mm:ss.mmm`, e.g. 00:09.437. */
  const clock = (ms: number): string => {
    const whole = Math.floor(ms)
    return `${pad(Math.floor(whole / 60_000), 2)}:${pad(Math.floor(whole / 1000) % 60, 2)}.${pad(whole % 1000, 3)}`
  }
  const seconds = (n: number): string => `${n} ${n === 1 ? 'second' : 'seconds'}`

  /** Polite and text-only: the string, and so the DOM, changes only on the announced seconds. */
  const announcement = $derived.by(() => {
    if (model.phase === 'gathering') return model.locked ? 'Wall locked in' : 'In capture lobby'
    if (model.phase === 'done') return outcome.title
    if (!counting) return ''
    if (deadline === null || left === 0) return mine ? 'Paint now' : 'Painting'
    const mark = ANNOUNCED_SECONDS.find((second) => second >= Math.ceil(left / 1000))
    if (mark === undefined) return 'Countdown started'
    return mine ? `Paint in ${seconds(mark)}` : `First painter in ${seconds(mark)}`
  })

  /** How the capture went, once the map shows it: the wall still open, closed, or filled in. */
  const outcome = $derived.by(() => {
    const { result } = model
    const pixels = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'pixel' : 'pixels'}`
    if (result === null) return { title: 'Capture finished', detail: model.locked ? 'Checking the map…' : null }
    if (result.missing > 0) return { title: 'Wall not closed', detail: `${pixels(result.missing)} of the wall aren't yours` }
    if (result.unfilled === null) return { title: 'Wall closed', detail: null }
    if (result.leaks) return { title: 'Wall not closed', detail: 'Your border has a gap between its ends' }
    if (result.unfilled > 0) return { title: 'Wall closed', detail: `Centre not filled yet: ${pixels(result.unfilled)}` }
    return { title: 'Captured', detail: null }
  })

  const guarding = $derived(model.anchor !== null && (model.phase === 'done' || (mine && left === 0)))
  /** The clock, the anchor watch or the finish: what the card shows even when collapsed. */
  const glance = $derived(guarding || counting || model.phase === 'done')

  /** The bar's line under the title: open lobbies, or the lobby's size and, once locked, readiness. */
  const summary = $derived.by(() => {
    if (listing) return [open === 0 ? 'None open' : `${open} open`]
    // A place left empty is nobody in the lobby.
    const size = painters(model.members.filter((member) => !member.vacant).length)
    // What the locked wall is for, through the countdown and after it.
    const gains = model.gained === null ? [] : [`gains ${model.gained.toLocaleString()}`]
    // The legs Start countdown waits on: guards and reserves don't hold it.
    const legs = model.members.filter((member) => member.length > 0 && !member.guard)
    if (!gathering || legs.length === 0) return [size, ...gains]
    const drafted = legs.filter((member) => member.drafted >= member.length).length
    // With Wait for Ready on, the painters it waits for too.
    const awaited = model.members.filter(({ ready }) => ready === 'ready' || ready === 'unready')
    const ready = awaited.filter((member) => member.ready === 'ready').length
    return [
      size,
      ...gains,
      `${drafted} of ${legs.length} drafted`,
      ...(model.waitForReady && awaited.length > 0 ? [`${ready} of ${awaited.length} ready`] : []),
    ]
  })

  /** The host's settings fold away to their values; open while they set up a lobby. */
  /** What the painter has typed into each server's code field, by server. */
  let codes = $state<Record<string, string>>({})

  let settingsOpen = $state(false)
  const guards = (n: number): string => `${n} ${n === 1 ? 'guard' : 'guards'}`
  const settingsSummary = $derived([
    plan.label,
    painters(model.painters),
    guards(model.guards),
    DISTRIBUTIONS.find(({ id }) => id === model.distribution)?.label ?? '',
    `${model.staggerMs} ms`,
    `${model.leadMs / 1000} s`,
    `${model.anchorInset} px inset`,
    ...(model.waitForReady ? ['Wait for Ready'] : []),
  ])

  const clampPainters = (n: number): number => Math.min(model.maxPainters, Math.max(1, Math.round(n)))
  const setPainters = (painters: number): void => onIntent({ type: 'set-painters', painters })
  const typePainters = (event: Event & { currentTarget: HTMLInputElement }): void => {
    const typed = Number(event.currentTarget.value)
    const painters = Number.isFinite(typed) ? clampPainters(typed) : model.painters
    // The model may not change, so put a refused or clamped value back by hand.
    event.currentTarget.value = String(painters)
    if (painters !== model.painters) setPainters(painters)
  }
</script>

<!-- A summary's values, each kept whole: a long summary wraps between them rather than hiding one. -->
{#snippet parts(values: readonly string[])}
  {#each values as value, index (index)}{#if index > 0}{' · '}{/if}<span class="part">{value}</span>{/each}
{/snippet}

<!-- A row's actions for whoever runs the lobby, in the shared menu. -->
{#snippet more(key: RowKey, name: string)}
  <Button label={`Actions for ${name}`} kind="ghost" size="compact" iconOnly popup="menu" popoverTarget={menuId} expanded={menuOpenFor(key)} onclick={(event) => { event.preventDefault(); void toggleMenu(key, event.currentTarget as HTMLButtonElement) }}><Icon name="kebab" size="0.875rem" /></Button>
{/snippet}

<MenuStyles />

<section class="card caelestis-surface" class:bare={model.collapsed && !glance && !model.message} aria-labelledby="capture-run-title">
  <!-- The bar: it stays when the card collapses, and toggles the rest. -->
  <h2 class="bar">
    <button bind:this={bar} type="button" class="disclosure" aria-expanded={!model.collapsed} aria-controls="capture-run-body" onclick={() => onIntent({ type: 'set-collapsed', collapsed: !model.collapsed })}>
      <span class="mark"><Icon name="painters" size="1.125rem" /></span>
      <span class="heading">
        <span class="title"><span id="capture-run-title">{listing ? 'Capture lobbies' : 'Capture lobby'}</span><span class="chevron"><Icon name="expandMore" /></span></span>
        <span class="summary">{#if !listing && model.named && model.server !== null}<span class="part server-name" title={model.server}>{model.server}</span>{' · '}{/if}{@render parts(summary)}</span>
      </span>
    </button>
  </h2>

  {#if guarding}
    <div class="clock" class:cut={model.anchor === 'cut'}>
      <p class="lead"><span>Anchor guard</span></p>
      <p class="big">{model.anchor === 'cut' ? 'Anchor cut' : 'Anchor holding'}</p>
      {#if model.anchor === 'cut'}<p>Repaint your line.</p>{/if}
      {#if model.phase === 'done' && model.result !== null}<p>{outcome.title}{#if outcome.detail !== null}: {outcome.detail}{/if}</p>{/if}
    </div>
  {:else if counting}
    {@const atSlot = mine && left === 0}
    <!-- Hidden from screen readers: the live region below speaks it on whole seconds instead. -->
    <div class="clock" class:now={atSlot} aria-hidden="true">
      <p class="lead">
        <span>{left > 0 ? (mine ? 'Paint in' : 'First painter in') : mine ? 'Paint now' : 'Painting'}</span>
        {#if model.anchor !== null}<span class="turn">Anchor guard</span>{:else if model.myTurn !== null}<span class="turn">{nth(model.myTurn)} of {model.turns}</span>{/if}
      </p>
      <p class="big">{clock(left)}</p>
    </div>
  {:else if model.phase === 'done'}
    <div class="result">
      <p class="big done">{outcome.title}</p>
      {#if outcome.detail !== null}<p>{outcome.detail}</p>{/if}
    </div>
  {/if}

  {#if model.message}<p class="message">{model.message}</p>{/if}

  <div class="body" id="capture-run-body" hidden={model.collapsed}>
    {#if listing}
      {#each model.servers as server (server.id)}
        <div class="server">
          {#if model.named}<h3 class="separator" title={server.name}>{server.name}</h3>{/if}
          {#if server.lobbies.length > 0}
            <ul class="lobbies" aria-label={model.named ? `Open lobbies on ${server.name}` : 'Open lobbies'}>
              {#each server.lobbies as lobby (lobby.id)}
                <li>
                  <span class="plan">
                    <span class="plan-label">{lobby.name}</span>
                    <span class="plan-stats">{@render parts([painters(lobby.members), ...(lobby.started ? ['Started'] : [])])}</span>
                  </span>
                  <Button label="Watch" size="compact" disabled={!lobby.canWatch} onclick={() => onIntent({ type: 'watch', id: lobby.id })}>Watch<span class="hidden">{` ${lobby.name}`}</span></Button>
                  {#if !lobby.started}<Button label="Join" size="compact" kind="primary" disabled={!lobby.canJoin} onclick={() => onIntent({ type: 'join', id: lobby.id })}>Join<span class="hidden">{` ${lobby.name}`}</span></Button>{/if}
                </li>
              {/each}
            </ul>
          {/if}
          {#if server.canOpen}
            <div class="actions">
              <Button label="New lobby" kind={open > 0 ? 'default' : 'primary'} size="small" onclick={() => onIntent({ type: 'open', server: server.id })}>New lobby{#if model.named}<span class="hidden">{` on ${server.name}`}</span>{/if}</Button>
              {#if server.canOpenPrivate}<Button label="New private lobby" size="small" onclick={() => onIntent({ type: 'open', server: server.id, private: true })}>New private lobby{#if model.named}<span class="hidden">{` on ${server.name}`}</span>{/if}</Button>{/if}
            </div>
          {/if}
          {#if server.canOpenPrivate}
            {@const typed = codes[server.id] ?? ''}
            <form class="code-join" onsubmit={(event) => { event.preventDefault(); const code = normaliseCaptureCode(typed); if (code !== null) onIntent({ type: 'join-code', server: server.id, code }) }}>
              <input class="caelestis-field" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="9" placeholder="Code" aria-label={model.named ? `Private lobby code on ${server.name}` : 'Private lobby code'} value={typed} oninput={(event) => (codes = { ...codes, [server.id]: event.currentTarget.value })} />
              <Button label="Join" size="small" type="submit" disabled={normaliseCaptureCode(typed) === null}>Join<span class="hidden">{' private lobby'}</span></Button>
            </form>
          {/if}
        </div>
      {/each}
    {:else}
      {#if model.code !== null}
        <div class="code-share">
          <span class="plan">
            <span class="plan-label">Private lobby</span>
            <span class="plan-stats">Code <span class="code">{model.code}</span></span>
          </span>
          <Button label="Copy code" kind="ghost" size="compact" onclick={() => void navigator.clipboard?.writeText(model.code ?? '')}>Copy<span class="hidden">{' code'}</span></Button>
          {#if model.canRun && gathering}<Button label="New code" kind="ghost" size="compact" onclick={() => onIntent({ type: 'new-code' })} />{/if}
        </div>
      {/if}
      {#if model.canRun && gathering}
        <div class="settings">
          <button type="button" class="disclosure" aria-expanded={settingsOpen} aria-controls="capture-run-settings" onclick={() => (settingsOpen = !settingsOpen)}>
            <span class="heading">
              <span class="title">Settings<span class="chevron"><Icon name="expandMore" /></span></span>
              <span class="summary">{@render parts(settingsSummary)}</span>
            </span>
          </button>
          <div class="grid" id="capture-run-settings" hidden={!settingsOpen}>
            <span class="label" id="capture-run-plan">Plan</span>
            <div class="choices plans-choice" role="group" aria-labelledby="capture-run-plan" aria-describedby="capture-run-plan-hint">
              {#each PLANS as option (option.id)}
                <Button label={option.label} size="small" pressed={model.planMode === option.id} onclick={() => onIntent({ type: 'set-plan-mode', mode: option.id })} />
              {/each}
            </div>
            <p class="hint" id="capture-run-plan-hint">{plan.hint}</p>
            <label for="capture-run-painters">Painters</label>
            <div class="stepper">
              <Button label="Fewer painters" kind="ghost" size="small" iconOnly disabled={model.painters <= 1} onclick={() => setPainters(model.painters - 1)}><Icon name="remove" /></Button>
              <input id="capture-run-painters" class="caelestis-field" type="number" inputmode="numeric" min="1" max={model.maxPainters} value={model.painters} onchange={typePainters} />
              <Button label="More painters" kind="ghost" size="small" iconOnly disabled={model.painters >= model.maxPainters} onclick={() => setPainters(model.painters + 1)}><Icon name="add" /></Button>
            </div>
            <span class="label" id="capture-run-guards">Anchor guards</span>
            <div class="stepper" role="group" aria-labelledby="capture-run-guards">
              <Button label="Fewer guards" kind="ghost" size="small" iconOnly disabled={model.guards <= 0} onclick={() => onIntent({ type: 'set-guards', guards: model.guards - 1 })}><Icon name="remove" /></Button>
              <output class="caelestis-field">{model.guards}</output>
              <Button label="More guards" kind="ghost" size="small" iconOnly disabled={model.guards >= model.maxGuards} onclick={() => onIntent({ type: 'set-guards', guards: model.guards + 1 })}><Icon name="add" /></Button>
            </div>
            <span class="label" id="capture-run-distribution">Legs</span>
            <div class="choices" role="group" aria-labelledby="capture-run-distribution">
              {#each DISTRIBUTIONS as option (option.id)}
                <Button label={option.label} size="small" pressed={model.distribution === option.id} onclick={() => onIntent({ type: 'set-distribution', distribution: option.id })} />
              {/each}
            </div>
            <span class="label" id="capture-run-stagger">Stagger</span>
            <div class="stepper" role="group" aria-labelledby="capture-run-stagger">
              <Button label="Shorter stagger" kind="ghost" size="small" iconOnly disabled={model.staggerMs <= MIN_CAPTURE_STAGGER_MS} onclick={() => onIntent({ type: 'set-stagger', staggerMs: model.staggerMs - CAPTURE_STAGGER_STEP_MS })}><Icon name="remove" /></Button>
              <output class="caelestis-field wide">{model.staggerMs} ms</output>
              <Button label="Longer stagger" kind="ghost" size="small" iconOnly disabled={model.staggerMs >= MAX_CAPTURE_STAGGER_MS} onclick={() => onIntent({ type: 'set-stagger', staggerMs: model.staggerMs + CAPTURE_STAGGER_STEP_MS })}><Icon name="add" /></Button>
            </div>
            <span class="label" id="capture-run-lead">Countdown</span>
            <div class="stepper" role="group" aria-labelledby="capture-run-lead">
              <Button label="Shorter countdown" kind="ghost" size="small" iconOnly disabled={model.leadMs <= MIN_CAPTURE_LEAD_MS} onclick={() => onIntent({ type: 'set-lead', leadMs: model.leadMs - CAPTURE_LEAD_STEP_MS })}><Icon name="remove" /></Button>
              <output class="caelestis-field wide">{model.leadMs / 1000} s</output>
              <Button label="Longer countdown" kind="ghost" size="small" iconOnly disabled={model.leadMs >= MAX_CAPTURE_LEAD_MS} onclick={() => onIntent({ type: 'set-lead', leadMs: model.leadMs + CAPTURE_LEAD_STEP_MS })}><Icon name="add" /></Button>
            </div>
            <span class="label" id="capture-run-inset">Anchor inset</span>
            <div class="stepper" role="group" aria-labelledby="capture-run-inset">
              <Button label="Shallower inset" kind="ghost" size="small" iconOnly disabled={model.anchorInset <= MIN_CAPTURE_ANCHOR_INSET} onclick={() => onIntent({ type: 'set-anchor-inset', anchorInset: model.anchorInset - 1 })}><Icon name="remove" /></Button>
              <output class="caelestis-field wide">{model.anchorInset} px</output>
              <Button label="Deeper inset" kind="ghost" size="small" iconOnly disabled={model.anchorInset >= MAX_CAPTURE_ANCHOR_INSET} onclick={() => onIntent({ type: 'set-anchor-inset', anchorInset: model.anchorInset + 1 })}><Icon name="add" /></Button>
            </div>
            <span class="label" aria-hidden="true">Wait for Ready</span>
            <!-- The whole cell toggles it, so the target is big enough for a finger. -->
            <label class="switch">
              <Toggle label="Wait for Ready" checked={model.waitForReady} onChange={(waitForReady) => onIntent({ type: 'set-wait-for-ready', waitForReady })} />
            </label>
          </div>
        </div>
      {/if}

      {#if model.members.length > 0}
        <ol class="members" aria-label="Paint order">
          {#each model.members as member, index (member.id)}
            {@const ready = member.length > 0 && member.drafted >= member.length}
            {@const actions = memberActions(member).length > 0}
            <li class:me={member.me} class:tools={ordered(member) || actions || (member.me && canWatch)}>
              {#if member.guard}<span class="place" aria-label="Anchor guard" title="Anchor guard">G</span>{:else if member.waiting}<span class="place"></span>{:else}<span class="place">{index + 1}</span>{/if}
              <span class="swatch" style:background-color={member.colour} aria-hidden="true"></span>
              <span class="who">
                <span class="name" title={member.name}>{member.name}{#if member.me}<span class="you">· You</span>{/if}</span>
                {#if roles(member).length > 0}<span class="role">{@render parts(roles(member))}</span>{/if}
              </span>
              <!-- A place left empty still shows its leg's count until the countdown: anyone can draft it. -->
              {#if member.length > 0 && member.painted !== null}
                {@const painted = member.painted >= member.length}
                <span class="ready" class:done={painted} aria-label={`${member.painted} of ${member.length} pixels painted`}>{#if painted}<Icon name="check" size="0.875rem" />{/if}{member.painted}/{member.length}</span>
              {:else if member.length > 0 && (gathering || !member.vacant)}
                <span class="ready" class:done={ready} aria-label={`${member.drafted} of ${member.length} pixels drafted`}>{#if ready}<Icon name="check" size="0.875rem" />{/if}{member.drafted}/{member.length}</span>
              {/if}
              {#if member.me && member.length > 0 && model.phase !== 'done' && model.canShowLine}
                <Button label="Show my line" kind="ghost" size="compact" iconOnly onclick={() => onIntent({ type: 'show-line' })}><Icon name="flyTo" size="0.875rem" /></Button>
              {/if}
              {#if ordered(member) || actions || (member.me && canWatch)}
                <span class="order">
                  {#if member.me && canWatch}<Button label="Watch" kind="ghost" size="compact" iconOnly onclick={() => onIntent({ type: 'watch' })}><Icon name="eye" size="0.875rem" /></Button>{/if}
                  <!-- The closer keeps their place: their row doesn't move, and moves step over it. -->
                  {#if ordered(member)}
                    {@const place = movable.indexOf(member)}
                    <Button label={`Move ${member.name} up`} kind="ghost" size="compact" iconOnly disabled={place === 0} onclick={() => onIntent({ type: 'move', id: member.id, by: -1 })}><Icon name="expandLess" size="0.875rem" /></Button>
                    <Button label={`Move ${member.name} down`} kind="ghost" size="compact" iconOnly disabled={place === movable.length - 1} onclick={() => onIntent({ type: 'move', id: member.id, by: 1 })}><Icon name="expandMore" size="0.875rem" /></Button>
                  {/if}
                  {#if actions}{@render more({ section: 'members', id: member.id }, member.name)}{/if}
                </span>
              {/if}
            </li>
          {/each}
        </ol>
        {#if latencyOrdered}
          <div class="actions">
            <Button label="Order by latency" kind="ghost" size="small" onclick={() => onIntent({ type: 'order-by-latency' })} />
          </div>
        {/if}
      {/if}

      {#if model.watchers.length > 0}
        <div class="watching">
          <h3 class="group" id="capture-run-watching">Watching ({model.watchers.length})</h3>
          <ul class="members" aria-labelledby="capture-run-watching">
            {#each model.watchers as watcher (watcher.id)}
              <li class:me={watcher.me}>
                <span class="place"></span>
                <span class="swatch" style:background-color={watcher.colour} aria-hidden="true"></span>
                <span class="who"><span class="name" title={watcher.name}>{watcher.name}{#if watcher.me}<span class="you">· You</span>{/if}</span></span>
                {#if (watcher.me && gathering) || actsOn(watcher)}
                  <span class="order">
                    {#if watcher.me && gathering}<Button label="Join" kind="ghost" size="compact" onclick={() => onIntent({ type: 'join' })} />{/if}
                    {#if actsOn(watcher)}{@render more({ section: 'watchers', id: watcher.id }, watcher.name)}{/if}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      {#if (model.role === 'painter' || model.role === 'guard') && gathering && model.locked}
        <ol class="steps" aria-label="What to do">
          <li>Make your way over to your leg by drawing like a caterpillar</li>
          <li>Wait for the countdown</li>
          <li>Click Paint when your timer hits 0</li>
          {#if model.role === 'guard'}<li>Watch and repair your anchor point</li>{/if}
        </ol>
      {/if}

      {#if gathering && model.locked && myReady !== null}
        <div class="ready-toggle">
          <Button label="Ready" size="small" pressed={myReady} onclick={() => onIntent({ type: 'set-ready', ready: !myReady })}>{#if myReady}<Icon name="check" size="0.875rem" />{/if}Ready</Button>
        </div>
      {/if}

      {#if model.canRun && gathering}
        <div class="plans">
          {#if model.locked}
            {#if model.needs > 0}<p class="plan-stats">{needs(model.needs)}</p>{/if}
            <Button label="Cancel proposed shape" size="small" onclick={() => onIntent({ type: 'unlock' })} />
          {:else}
            {#if model.proposals.length > 0}
              <ul aria-label="Proposals">
                {#each model.proposals as proposal (proposal.id)}
                  <li class:own={proposal.own}>
                    <span class="plan">
                      <span class="plan-label">{proposal.label}</span>
                      {#if proposal.planning}
                        <span class="plan-stats">Planning…</span>
                      {:else}
                        <span class="plan-stats">Gains {proposal.gained.toLocaleString()} · paints {proposal.pixels.toLocaleString()}</span>
                        {#if proposal.detached}<span class="plan-stats refused">Doesn't touch your territory</span>
                        {:else if proposal.refused > 0}<span class="plan-stats refused">{refused(proposal.refused)}</span>{/if}
                        {#if proposal.over > 0}<span class="plan-stats refused">{over(proposal.over)}</span>{/if}
                        {#if proposal.spread}<span class="plan-stats refused">Too spread out: draw it in a smaller area</span>{/if}
                        {#if proposal.needs > 0}<span class="plan-stats">{needs(proposal.needs)}</span>{/if}
                      {/if}
                    </span>
                    {#if proposal.own}
                      <Button label="Remove wall" size="compact" kind="danger-ghost" onclick={() => onIntent({ type: 'remove-wall' })} />
                      <Button label="Redraw" size="compact" kind="ghost" onclick={() => onIntent({ type: 'draw-wall' })} />
                    {/if}
                    <Button label="Lock in" size="compact" disabled={!lockable(proposal)} onclick={() => onIntent({ type: 'lock', id: proposal.id })}>Lock in<span class="hidden">{` ${proposal.label}`}</span></Button>
                  </li>
                {/each}
              </ul>
            {/if}
            <div class="plan-actions">
              {#if !model.proposals.some((proposal) => proposal.own)}
                <Button label="Draw a wall" size="small" onclick={() => onIntent({ type: 'draw-wall' })} />
              {/if}
              <Button label="Start without a shape" size="small" disabled={!model.canStart} onclick={() => onIntent({ type: 'go' })} />
            </div>
          {/if}
        </div>
      {/if}
    {/if}

    {#if !listing && (gathering || model.phase === 'done' || model.canRun || watching)}
      <footer>
        <!-- A watcher holds no place, so they leave even mid-countdown. -->
        {#if !counting || watching}<Button label="Leave" kind="ghost" size="small" onclick={() => onIntent({ type: 'leave' })} />{/if}
        {#if model.canTakeHost}<Button label="Take host" kind="ghost" size="small" onclick={() => onIntent({ type: 'take-host' })} />{/if}
        {#if model.canRun}
          <span class="end">
            <Button label="Close lobby" kind="danger-ghost" size="small" onclick={() => onIntent({ type: 'close' })} />
            {#if model.canStop}<Button label="Cancel countdown" size="small" onclick={() => onIntent({ type: 'stop' })} />{/if}
            {#if gathering && model.locked}<Button label="Start countdown" kind="primary" size="small" disabled={!model.canStart} onclick={() => onIntent({ type: 'go' })} />{/if}
            {#if model.phase === 'done'}<Button label="Plan next shape" kind="primary" size="small" onclick={() => onIntent({ type: 'unlock' })} />{/if}
          </span>
        {/if}
      </footer>
    {/if}
  </div>

  <div bind:this={menu} id={menuId} class="row-menu caelestis-menu caelestis-dropdown" popover="auto" role="menu" aria-label={shownMenu === null ? 'Actions' : picking ? `Switch ${shownMenu.name} with` : `Actions for ${shownMenu.name}`} tabindex="-1" onbeforetoggle={(event) => { menuOpen = event.newState === 'open'; if (!menuOpen) { picking = false; focused = null } }} onkeydown={menuKeydown}>
    <!-- By what each does or whom it switches in, never position: a button stays with its painter. -->
    {#each shownMenu?.actions ?? [] as action (action.key)}
      <button class="caelestis-menu-item" class:danger={action.intent?.type === 'kick'} type="button" role="menuitem" tabindex="-1" onfocus={() => (focused = action.key)} onclick={() => void choose(action)}>{action.label}</button>
    {/each}
  </div>

  <!-- Mounted for the card's lifetime so changes are announced; not atomic, so a countdown tick
       does not repeat the message. -->
  <div class="hidden" role="status">
    <p>{announcement}</p>
    <p>{model.message ?? ''}</p>
  </div>
</section>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    box-sizing: border-box;
    inline-size: 17rem;
    max-inline-size: 100%;
    max-block-size: inherit;
    overflow-y: auto;
    padding: 0.25rem 0.75rem 0.75rem;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius);
    background: var(--caelestis-surface);
    color: var(--caelestis-text);
    box-shadow: var(--caelestis-popover-shadow);
    font: 400 0.8125rem/1.4 var(--caelestis-font);
  }
  /* Collapsed to the bar alone, the card frames it evenly. */
  .card.bare { padding-block-end: 0.25rem; }
  p { margin: 0; }
  h2, h3 { margin: 0; font: inherit; }
  .body { display: flex; flex-direction: column; gap: 0.5rem; }

  /* The bar's button spans the card, so the whole bar toggles it; the settings use the same row. */
  /* The chevron rides the title line, so the summary under it has the full width. */
  .disclosure {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    box-sizing: border-box;
    inline-size: calc(100% + 1rem);
    min-block-size: 2.5rem;
    margin-inline: -0.5rem;
    padding: 0.25rem 0.5rem;
    border: 0;
    border-radius: calc(var(--caelestis-radius) - 2px);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
    touch-action: manipulation;
  }
  @media (hover: hover) {
    .disclosure:hover { background: color-mix(in oklab, currentColor 8%, transparent); }
  }
  .disclosure:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: -2px; }
  .heading { display: flex; flex: 1; flex-direction: column; min-inline-size: 0; }
  .title { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; font: 600 0.875rem/1.25rem var(--caelestis-font); }
  .mark { display: grid; flex: none; place-items: center; }
  .summary { color: var(--caelestis-muted-text); font-size: 0.75rem; line-height: 1.3; font-variant-numeric: tabular-nums; }
  .part { white-space: nowrap; }
  /* A long server name gives way to the lobby's size rather than widening the card. */
  .server-name { display: inline-block; max-inline-size: 100%; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
  .chevron { display: grid; flex: none; place-items: center; color: var(--caelestis-muted-text); }
  [aria-expanded='true'] .chevron { rotate: 180deg; }
  @media (prefers-reduced-motion: no-preference) {
    .chevron { transition: rotate var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out); }
  }

  .place, .ready, .plan-stats, .turn, .big { font-variant-numeric: tabular-nums; }

  .settings { display: flex; flex-direction: column; gap: 0.5rem; padding-block-end: 0.5rem; border-block-end: 1px solid var(--caelestis-border); }
  .settings .title { font-size: 0.8125rem; }
  .grid { display: grid; grid-template-columns: max-content 1fr; align-items: center; gap: 0.5rem; }
  .grid :is(label, .label) { font-weight: 600; }
  .grid .stepper output {
    display: grid;
    place-items: center;
    inline-size: 3rem;
    block-size: 2rem;
    font: 600 0.875rem/1 var(--caelestis-font);
    font-variant-numeric: tabular-nums;
  }
  .grid .stepper output.wide { inline-size: 4.5rem; }
  .body[hidden], .grid[hidden] { display: none; }
  .stepper, .choices { display: flex; align-items: center; gap: 0.125rem; }
  /* Three names don't fit the value column: the plan takes the full width, its hint under it. */
  .grid :is(.plans-choice, .hint) { grid-column: 1 / -1; }
  .plans-choice > :global(button) { flex: 1 1 auto; }
  .hint { margin-block-start: -0.25rem; color: var(--caelestis-muted-text); font-size: 0.75rem; line-height: 1.3; }
  .switch { display: flex; align-items: center; min-block-size: 2rem; cursor: pointer; }
  .stepper input {
    inline-size: 3rem;
    block-size: 2rem;
    padding: 0 0.25rem;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius);
    background: var(--caelestis-raised-surface);
    color: inherit;
    font: 600 0.875rem/1 var(--caelestis-font);
    font-variant-numeric: tabular-nums;
    text-align: center;
    appearance: textfield;
  }
  .stepper input::-webkit-inner-spin-button, .stepper input::-webkit-outer-spin-button { margin: 0; appearance: none; }
  .stepper input:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }

  /* Read at a glance over a live map: large tabular numerals, the lead word smaller. */
  .big { font: 700 1.75rem/1.1 var(--caelestis-font); font-variant-numeric: tabular-nums; }
  .big.done { font-size: 1.25rem; }
  .result { display: flex; flex-direction: column; gap: 0.125rem; }
  .result p:not(.big) { color: var(--caelestis-muted-text); }
  .lead { display: flex; justify-content: space-between; gap: 0.5rem; color: var(--caelestis-muted-text); font-weight: 600; }
  .turn { font-weight: 400; }
  /* At this painter's slot the lead and the zeroed clock both turn primary; the words carry it too. */
  .clock.now :is(.lead span:first-child, .big) { color: var(--caelestis-primary); }
  .clock.cut .big { color: var(--caelestis-danger); }

  .members, .plans ul, .lobbies { display: flex; flex-direction: column; gap: 0.125rem; margin: 0; padding: 0; list-style: none; }
  .members li {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 1.75rem;
    padding-inline: 0.375rem 0.125rem;
    border-radius: calc(var(--caelestis-radius) - 2px);
  }
  .members li.me { background: var(--caelestis-raised-surface); }
  .place { inline-size: 1rem; color: var(--caelestis-muted-text); text-align: end; }
  .swatch { flex: none; inline-size: 0.75rem; block-size: 0.75rem; border: 1px solid color-mix(in oklab, var(--caelestis-text) 30%, transparent); border-radius: 2px; }
  .who { display: flex; flex: 1; flex-direction: column; min-inline-size: 0; }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .you { margin-inline-start: 0.25em; color: var(--caelestis-muted-text); }
  .role { color: var(--caelestis-muted-text); font-size: 0.75rem; line-height: 1.2; }
  .ready { display: inline-flex; align-items: center; gap: 0.125rem; color: var(--caelestis-muted-text); }
  .ready.done { color: var(--caelestis-success); }
  .order { display: inline-flex; align-items: center; }

  .watching { display: flex; flex-direction: column; gap: 0.125rem; }
  .group { margin: 0; padding-inline: 0.375rem; color: var(--caelestis-muted-text); font: 600 0.75rem/1.5 var(--caelestis-font); }
  .row-menu { inline-size: 11rem; }
  .row-menu button { inline-size: 100%; }
  .row-menu button.danger { color: var(--caelestis-danger); }

  .plans { display: flex; flex-direction: column; align-items: start; gap: 0.375rem; padding-block-start: 0.5rem; border-block-start: 1px solid var(--caelestis-border); }
  .plans ul { align-self: stretch; }
  .plans li, .lobbies li { display: flex; align-items: center; gap: 0.5rem; padding: 0.25rem 0.375rem; border-radius: calc(var(--caelestis-radius) - 2px); }
  .plan { display: flex; flex: 1; flex-direction: column; min-inline-size: 0; }
  .plan-label { font-weight: 600; overflow-wrap: anywhere; }
  .plan-stats { color: var(--caelestis-muted-text); font-size: 0.75rem; }
  .plan-stats.refused { color: var(--caelestis-danger); }
  /* Its buttons leave the drawn wall's name no room beside them: they go on a line under it. */
  .plans li.own { flex-wrap: wrap; row-gap: 0.25rem; }
  .plans li.own .plan { flex: 1 0 100%; }
  .plans li.own :global(button:first-of-type) { margin-inline-start: auto; }

  .message { color: var(--caelestis-muted-text); overflow-wrap: anywhere; }

  .steps { display: flex; flex-direction: column; gap: 0.375rem; margin: 0; padding-inline-start: 1.25rem; }
  .steps li::marker { color: var(--caelestis-muted-text); font-variant-numeric: tabular-nums; }

  footer, .actions, .plan-actions, .code-join, .code-share { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
  .code-join input { inline-size: 6.5rem; text-transform: uppercase; letter-spacing: 0.08em; }
  .code-share .plan { flex: 1 1 auto; }
  .code { font-variant-numeric: tabular-nums; letter-spacing: 0.08em; font-weight: 600; }
  .server { display: flex; flex-direction: column; gap: 0.5rem; }
  /* Each server's lobbies under its name, a rule between one server and the next. */
  .server + .server { padding-block-start: 0.5rem; border-block-start: 1px solid var(--caelestis-border); }
  .separator { overflow: hidden; color: var(--caelestis-muted-text); font: 600 0.75rem/1.3 var(--caelestis-font); text-overflow: ellipsis; white-space: nowrap; }
  .end { display: flex; gap: 0.375rem; margin-inline-start: auto; }

  /*
   * A finger needs a 44px target. Every button in the card grows to it, the steppers' fields with
   * them, and a row the host orders puts its buttons on a line of their own under the name.
   */
  @media (pointer: coarse) {
    .card :global(button:is(.compact, .small)) { --button-size: 2.75rem; }
    .disclosure { min-block-size: 2.75rem; }
    /* The 44px steppers keep their width; a long label such as "Anchor guards" wraps instead of
       pushing the card sideways. */
    .grid { grid-template-columns: minmax(0, 1fr) max-content; }
    .grid :is(label, .label) { overflow-wrap: anywhere; }
    .grid .stepper :is(input, output) { block-size: 2.75rem; }
    .switch { min-block-size: 2.75rem; }
    .grid .stepper output.wide { inline-size: 4rem; }
    .stepper { gap: 0; }
    .members li.tools { flex-wrap: wrap; row-gap: 0; padding-block-start: 0.375rem; }
    .members li.tools .who { flex: 1 0 calc(100% - 2.75rem); }
    /* The second line: readiness under the name, the buttons at the end. */
    .members li.tools .ready { margin-inline-start: 2.75rem; }
    .members li.tools .order { margin-inline-start: auto; }
    .row-menu button { min-block-size: 2.75rem; }
  }

  .hidden { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
