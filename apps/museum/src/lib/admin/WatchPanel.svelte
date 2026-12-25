<script lang="ts">
  /** The areas the recorder is asked to watch or check: what it does with each, and a new one
   * from an area selected on the map. */
  import { onMount, tick } from 'svelte'
  import { canvasAt, framingRect, type Rect, screenRect, spanning } from '../export.ts'
  import { cssPerPixel, fromCanvas, toCanvas } from '../geo.ts'
  import type { MapTool } from '../map-tool.ts'
  import '../panel.css'
  import Section from '../Section.svelte'
  import WatchForm from './WatchForm.svelte'
  import {
    type Board,
    checkStatus,
    momentName,
    pixelsOf,
    recorderStatus,
    sizeName,
    stageOf,
    type Tiles,
    tilesUnder,
    type Watch,
    type WatchInput,
    watchStatus,
  } from './watches.ts'

  let { view, size, beside, open, onOpen, selection, onSelect, flyTo }: MapTool = $props()

  const REFRESH_MS = 5000
  /** As the export panel: narrower than this it is a sheet along the bottom. */
  const NARROW = 640
  /** The room the panel takes at the map's right, with the tools beside it, and a column of
   * those tools. */
  const PANEL_ROOM = 368
  const COLUMN = 48
  /** The sheet's height at most, as a share of the window (the style below), and the search
   * field above the map. */
  const SHEET = 0.5
  const SEARCH = 64
  const GAP = 12
  /** The room left around an area the map flies to, as a share of the area. */
  const MARGIN = 0.5
  const FAILED = 'The museum didn’t answer. Reload the page if you’ve been signed out.'

  const unix = () => Math.floor(Date.now() / 1000)
  let now = $state(unix())
  let board = $state.raw<Board>()
  let error = $state<string>()
  let busy = $state(false)
  /** The watch whose area is selected, when it isn't a new one. */
  let edited = $state.raw<Watch>()
  let sections = $state({ running: true, planned: true, checks: true, finished: false })
  let panel = $state<HTMLElement>()
  let innerHeight = $state(0)

  const at = (stage: ReturnType<typeof stageOf>) =>
    (board?.watches ?? []).filter((watch) => stageOf(watch, now) === stage)
  const running = $derived(at('running'))
  const planned = $derived(at('planned'))
  const finished = $derived(at('finished').reverse())
  const checks = $derived(board?.checks ?? [])
  const quiet = $derived(board && recorderStatus(board.recorder, now))
  const shards = $derived(board?.recorder?.shards)
  const sheet = $derived(size.width < NARROW)

  /** The part of the map the panel leaves free, in CSS pixels. */
  const free = $derived(
    sheet
      ? { top: SEARCH, width: size.width, height: Math.max(120, size.height - GAP - innerHeight * SHEET - SEARCH) }
      : { top: 0, width: Math.max(200, size.width - PANEL_ROOM - (beside ? COLUMN : 0)), height: size.height },
  )

  $effect(() => {
    if (!open || !selection) edited = undefined
  })

  async function refresh() {
    now = unix()
    if (document.hidden) return
    try {
      const response = await fetch('/admin/watches', { redirect: 'manual' })
      if (!response.ok) throw new Error()
      board = await response.json()
      if (error === FAILED) error = undefined
    } catch {
      error = FAILED
    }
  }

  onMount(() => {
    void refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    return () => clearInterval(timer)
  })

  /** Sends a change and shows what came of it; `false` when it wasn't taken. */
  async function send(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: WatchInput | Tiles): Promise<boolean> {
    busy = true
    error = undefined
    try {
      // Signed out, Access answers with a redirect to its own page.
      const response = await fetch(`/admin/${path}`, {
        method,
        redirect: 'manual',
        headers: { 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      })
      if (!response.ok) {
        const answer: { message?: string } | null = await response.json().catch(() => null)
        error = answer?.message ?? FAILED
        return false
      }
      await refresh()
      return true
    } catch {
      error = FAILED
      return false
    } finally {
      busy = false
    }
  }

  async function select(area: Rect, watch?: Watch) {
    error = undefined
    edited = watch
    onSelect(area)
    await tick()
    panel?.focus()
  }

  /** Selects the middle of what the panel leaves free of the map. */
  function selectMiddle() {
    const { top, width, height } = free
    const corner = (share: number) => canvasAt(view, width * share, top + height * share, size)
    void select(spanning(corner(0.25), corner(0.75)))
  }

  async function finish(done: Promise<boolean>) {
    // Closed meanwhile, or given way to Share or download: a selection now isn't this one's.
    if (!(await done) || !open) return
    onSelect(undefined)
    await tick()
    panel?.focus()
  }

  /** Takes the map to an area, in the middle of what the panel leaves free. */
  function show(area: Tiles) {
    const { x, y } = pixelsOf(area)
    const margin = ((x[1] - x[0]) * MARGIN) / 2
    const around = { x: [x[0] - margin, x[1] + margin], y: [y[0] - margin, y[1] + margin] } satisfies Rect
    const { zoom } = framingRect(around, free)
    const scale = cssPerPixel(zoom)
    const right = (size.width - free.width) / 2 / scale
    const down = (size.height / 2 - free.top - free.height / 2) / scale
    flyTo({ ...fromCanvas((x[0] + x[1]) / 2 + right, (y[0] + y[1]) / 2 + down), zoom })
  }

  function edit(watch: Watch) {
    show(watch)
    void select(pixelsOf(watch), watch)
  }
</script>

<svelte:window bind:innerHeight />

{#snippet outline(area: Tiles, dashed: boolean)}
  {@const box = screenRect(view, pixelsOf(area), size)}
  <div
    class={['area', { dashed }]}
    style:left={`${box.left}px`}
    style:top={`${box.top}px`}
    style:width={`${box.width}px`}
    style:height={`${box.height}px`}
  ></div>
{/snippet}

<!-- The running watches, the planned ones dashed, and the whole tiles a selection takes in. -->
{#if open}
  <div class="areas" style:width={`${size.width}px`} style:height={`${size.height}px`} aria-hidden="true">
    {#each [...running, ...planned] as watch (watch.id)}
      {#if watch.id !== edited?.id}{@render outline(watch, watch.from > now)}{/if}
    {/each}
    {#if selection}{@render outline(tilesUnder(selection), true)}{/if}
  </div>
{/if}

<!-- Last in the tools' column, beneath Compare, or beside Share or download on a short map. -->
<button class={['toggle', 'caelestis-bevel', { beside }]} aria-label="Watches" title="Watches" aria-pressed={open} onclick={() => onOpen(!open)}>
  <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
    <path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
    <circle cx="10" cy="10" r="2.5" fill="none" stroke="currentColor" stroke-width="1.5" />
  </svg>
</button>

{#snippet item(watch: Watch, current: boolean)}
  <li>
    <button class="name" title="Show on the map" onclick={() => show(watch)}>{watch.name || sizeName(watch)}</button>
    <p class="label">{watchStatus(watch, now, shards)}</p>
    <p class="label">{momentName(watch.from)} – {momentName(watch.until)} UTC</p>
    {#if current}
      <div class="changes">
        <button class="secondary now caelestis-bevel" disabled={busy} onclick={() => edit(watch)}>Edit</button>
        <button class="secondary now caelestis-bevel" disabled={busy} onclick={() => send('DELETE', `watches?id=${watch.id}`)}>
          {watch.from > now ? 'Remove' : 'End now'}
        </button>
      </div>
    {/if}
  </li>
{/snippet}

{#if open}
  <section
    bind:this={panel}
    class={['panel', 'caelestis-panel-surface', 'watches', { sheet, beside }]}
    aria-label="Watches"
    tabindex="-1"
    style:max-height={sheet ? undefined : `${size.height - 2 * GAP}px`}
  >
    <header>
      <h2>{selection ? (edited ? 'Edit watch' : 'New watch') : 'Watches'}</h2>
      <button
        class="close caelestis-bevel"
        aria-label={selection ? 'Cancel' : 'Close'}
        title={selection ? 'Cancel (Esc)' : 'Close'}
        onclick={() => (selection ? onSelect(undefined) : onOpen(false))}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
        </svg>
      </button>
    </header>

    {#if selection}
      {@const area = tilesUnder(selection)}
      <WatchForm
        {area}
        watch={edited}
        limits={board?.recorder?.limits}
        {now}
        {busy}
        {error}
        onSave={(watch) => finish(edited ? send('PUT', `watches?id=${edited.id}`, watch) : send('POST', 'watches', watch))}
        onCheck={() => finish(send('POST', 'checks', area))}
      />
    {:else}
      <div class="scroll">
        {#if board && !board.watches.length && !checks.length}<p class="label empty">No watches yet</p>{/if}
        {#if running.length}
          <Section title="Running" summary={String(running.length)} bind:open={sections.running}>
            <ul>{#each running as watch (watch.id)}{@render item(watch, true)}{/each}</ul>
          </Section>
        {/if}
        {#if planned.length}
          <Section title="Planned" summary={String(planned.length)} bind:open={sections.planned}>
            <ul>{#each planned as watch (watch.id)}{@render item(watch, true)}{/each}</ul>
          </Section>
        {/if}
        {#if checks.length}
          <Section title="Checks" summary={String(checks.length)} bind:open={sections.checks}>
            <ul>
              {#each checks as check (check.id)}
                <li>
                  <button class="name" title="Show on the map" onclick={() => show(check)}>
                    {sizeName(check)}, {momentName(check.asked)} UTC
                  </button>
                  {#each checkStatus(check, shards) as line (line)}<p class="label">{line}</p>{/each}
                </li>
              {/each}
            </ul>
          </Section>
        {/if}
        {#if finished.length}
          <Section title="Finished" summary={String(finished.length)} bind:open={sections.finished}>
            <ul>{#each finished as watch (watch.id)}{@render item(watch, false)}{/each}</ul>
          </Section>
        {/if}
      </div>
      <footer class="group">
        {#if quiet}<p class="error" role="status">{quiet}</p>{/if}
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        <button class="primary caelestis-bevel" onclick={selectMiddle}>Select an area</button>
      </footer>
    {/if}
  </section>
{/if}

<style>
  .areas {
    position: fixed;
    top: 0;
    left: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .area {
    position: absolute;
    box-sizing: border-box;
    border: 2px solid var(--accent);
    outline: 1px solid var(--background);
  }
  .area.dashed {
    border-style: dashed;
  }
  /* Beside the tools' column, level with its top. */
  .watches {
    top: 12px;
    right: 60px;
    outline: none;
  }
  .watches.beside {
    right: calc(60px + 48px);
  }
  .watches.sheet {
    top: auto;
    right: 12px;
    max-height: min(50vh, calc(100vh - var(--bar) - 24px));
  }
  .toggle {
    position: fixed;
    top: calc(12px + 4 * (40px + 8px));
    right: 12px;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
    color: var(--text);
    cursor: pointer;
    --caelestis-bevel-size: 40px;
  }
  .toggle.beside {
    top: calc(12px + 2 * (40px + 8px));
    right: calc(12px + 48px);
  }
  :global([data-caelestis-style='classic']) .toggle {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  :global([data-caelestis-style='classic']) .toggle:hover {
    background: var(--hover);
  }
  :global([data-caelestis-style='classic']) .toggle[aria-pressed='true'] {
    background: var(--selected);
  }
  .toggle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  h2 {
    flex: 1;
    margin: 0;
    font: 500 var(--size) / 1.4 var(--font);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 12px;
  }
  li + li {
    border-top: 1px solid var(--border);
  }
  .name {
    align-self: flex-start;
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    font: var(--size) / 1.4 var(--font);
    text-align: start;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .name:hover {
    text-decoration: underline;
  }
  .changes {
    display: flex;
    gap: 8px;
    margin-top: 4px;
  }
  .empty {
    padding: 4px 12px 12px;
  }
  @media (pointer: coarse) {
    .name {
      min-height: 32px;
    }
  }
</style>
