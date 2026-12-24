<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import {
    CHARGE_COOLDOWN_MS,
    chargesToWait,
    DROPLETS_PER_LEVEL,
    DROPLETS_PER_PIXEL,
    FLAG_BATCH,
    FLAG_RECOVERY,
    levelAt,
    MOST_PIXELS_PAINTED,
    PAINT_CHARGES_PACK,
    pixelsForLevel,
    TILE_SIZE,
    WORLD_TILES,
    WPLACE_OPAQUE_ALPHA,
  } from '@caelestis/shared'
  import { Checkbox } from '@caelestis/ui'
  import { untrack } from 'svelte'
  import { duration, whole } from '#lib/tools/format.js'
  import ToolPage from '#lib/tools/ToolPage.svelte'

  const MINUTE_MS = 60_000
  const HOUR_MS = 60 * MINUTE_MS
  /** Past this, a finish date says nothing useful. */
  const DATED_MS = 10 * 365 * 24 * HOUR_MS
  const FULL_PACE = 100
  /** Where an established painter stands. */
  const TYPICAL_LEVEL = 500
  const MAP_PIXELS = (WORLD_TILES * TILE_SIZE) ** 2
  /** Past a century of painting. */
  const MAX_LEVEL = Math.floor(levelAt(MOST_PIXELS_PAINTED))

  let pixels = $state<number | null>(10_000)
  let painters = $state<number | null>(10)
  let pace = $state(FULL_PACE)
  let flags = $state(false)
  let droplets = $state(false)
  let level = $state<number | null>(TYPICAL_LEVEL)
  let counted = $state<string | null>(null)
  // The finish date counts from the visitor's clock, never the build's, and keeps up with it.
  let now = $state<number | null>(null)
  $effect(() => {
    now = Date.now()
    const clock = setInterval(() => {
      now = Date.now()
    }, MINUTE_MS)
    return () => clearInterval(clock)
  })

  const team = $derived(Math.max(0, Math.floor(painters ?? 0)))
  const left = $derived(Math.min(MAP_PIXELS, Math.max(0, Math.round(pixels ?? 0))))
  /**
   * Nobody paints more than a century's pixels, so a bigger template takes more painters. A count
   * past the map is a typo, not a template, so it asks for none.
   */
  const fewestPainters = $derived(
    (pixels ?? 0) > MAP_PIXELS ? 0 : Math.ceil(left / MOST_PIXELS_PAINTED),
  )
  /** The limit a field breaks, shown in place of the estimate. */
  const limit = $derived(
    (pixels ?? 0) > MAP_PIXELS
      ? m.finish_limit_map({ max: whole(MAP_PIXELS) })
      : fewestPainters > 1 && team < fewestPainters
        ? m.finish_limit_painters({ count: whole(fewestPainters) })
        : droplets && (level ?? 0) > MAX_LEVEL
          ? m.finish_limit_level({ max: whole(MAX_LEVEL) })
          : null,
  )
  const enoughPainters = (): void => {
    if (fewestPainters > 1 && team < fewestPainters) painters = fewestPainters
  }
  // On a new pixel count; the painters field itself catches up once committed, not mid-typing.
  $effect(() => {
    void fewestPainters
    untrack(enoughPainters)
  })
  // Painters split the template evenly, so the finish is the wait of one painter's share.
  const ms = $derived.by(() => {
    if (left === 0) return 0
    if (team === 0 || pace === 0) return Infinity
    const charges = chargesToWait(Math.ceil(left / team), {
      painted: pixelsForLevel(Math.min(MAX_LEVEL, Math.max(1, Math.floor(level ?? 1)))),
      flag: flags,
      spend: droplets ? 'charges' : 'none',
    })
    return (charges * CHARGE_COOLDOWN_MS) / (pace / FULL_PACE)
  })
  const perHour = $derived(Number.isFinite(ms) && ms > 0 ? (left / ms) * HOUR_MS : 0)
  const finish = $derived(
    now !== null && ms > 0 && ms < DATED_MS
      ? new Date(now + ms).toLocaleString(undefined, {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : null,
  )

  /** Fill in the template's pixel count: every pixel opaque enough for Wplace to paint. */
  const count = async (file: File): Promise<void> => {
    try {
      const bitmap = await createImageBitmap(file)
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
      if (context === null) throw new Error('No 2D canvas')
      context.drawImage(bitmap, 0, 0)
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height)
      let opaque = 0
      for (let alpha = 3; alpha < data.length; alpha += 4) if ((data[alpha] ?? 0) >= WPLACE_OPAQUE_ALPHA) opaque++
      pixels = opaque
      counted = m.finish_counted({ count: whole(opaque), file: file.name })
    } catch {
      counted = m.finish_unreadable({ file: file.name })
    }
  }
</script>

<ToolPage
  title={m.finish_title()}
  lede={m.finish_lede()}
  description={m.finish_description()}
  path="/tools/finish-time/"
>
  <form class="flex flex-col gap-6" onsubmit={(event) => event.preventDefault()}>
    <div class="grid gap-6 sm:grid-cols-2">
      <label class="flex flex-col gap-2">
        {m.finish_pixels_left()}
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" max={MAP_PIXELS} step="1" bind:value={pixels} />
      </label>
      <label class="flex flex-col gap-2">
        {m.finish_painters()}
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min={fewestPainters > 1 ? fewestPainters : 0} step="1" bind:value={painters} onchange={enoughPainters} />
      </label>
    </div>

    <div class="flex flex-col gap-2">
      <label class="self-start has-focus-visible:outline-2 has-focus-visible:outline-accent">
        <span class="pixel-button inline-flex cursor-pointer items-center">{m.finish_count_from_image()}</span>
        <input
          class="sr-only"
          type="file"
          accept="image/*"
          onchange={(event) => {
            const file = event.currentTarget.files?.[0]
            if (file) void count(file)
          }}
        />
      </label>
      {#if counted}<p class="text-muted" aria-live="polite">{counted}</p>{/if}
    </div>

    <label class="flex flex-col gap-2">
      <span class="flex flex-wrap justify-between gap-x-4">
        {m.finish_how_often()}
        <span class="text-muted">
          {pace !== FULL_PACE
            ? m.finish_pace_percent({ percent: pace })
            : flags
              ? m.finish_pace_flags({ batch: FLAG_BATCH })
              : m.finish_pace_full()}
        </span>
      </span>
      <input
        class="caelestis-slider w-full"
        type="range"
        min="0"
        max={FULL_PACE}
        step="5"
        style:--fill="{pace}%"
        bind:value={pace}
      />
    </label>

    <label class="flex items-start gap-3">
      <span class="mt-1 flex"><Checkbox checked={flags} onChange={(checked) => (flags = checked)} /></span>
      <span class="flex flex-col gap-1">
        {m.finish_flags()}
        <span class="text-muted">
          {m.finish_flags_hint({ percent: FLAG_RECOVERY * 100, batch: FLAG_BATCH })}
        </span>
      </span>
    </label>

    <label class="flex items-start gap-3">
      <span class="mt-1 flex"><Checkbox checked={droplets} onChange={(checked) => (droplets = checked)} /></span>
      <span class="flex flex-col gap-1">
        {m.finish_droplets()}
        <span class="text-muted">
          {m.finish_droplets_hint({
            perPixel: DROPLETS_PER_PIXEL,
            perLevel: DROPLETS_PER_LEVEL,
            droplets: PAINT_CHARGES_PACK.droplets,
            charges: PAINT_CHARGES_PACK.charges,
          })}
        </span>
      </span>
    </label>

    {#if droplets}
      <div class="grid gap-6 sm:grid-cols-2">
        <label class="flex flex-col gap-2">
          {m.finish_level()}
          <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="1" max={MAX_LEVEL} step="1" bind:value={level} />
        </label>
      </div>
    {/if}
  </form>

  <output class="panel flex flex-col gap-3 p-6" aria-live="polite">
    {#if limit}
      <span>{limit}</span>
    {:else}
      <span class="text-muted">{left === 0 ? m.finish_done() : m.finish_finished_in()}</span>
      <span class="text-xl">{left === 0 ? m.finish_nothing_left() : duration(ms)}</span>
      {#if left > 0 && perHour === 0}
        <span class="text-muted">{m.finish_nobody()}</span>
      {:else if left > 0}
        {#if finish}<span>{m.finish_around({ time: finish })}</span>{/if}
        <span class="text-muted">{m.finish_per_hour({ count: whole(perHour) })}</span>
      {/if}
    {/if}
  </output>

  <p class="text-muted">
    {m.finish_note({
      seconds: CHARGE_COOLDOWN_MS / 1000,
      perHour: whole(HOUR_MS / CHARGE_COOLDOWN_MS),
    })}
  </p>
</ToolPage>
