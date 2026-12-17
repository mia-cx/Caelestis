<script lang="ts">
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
      ? `Pixels left to paint goes up to ${whole(MAP_PIXELS)}, the whole map.`
      : fewestPainters > 1 && team < fewestPainters
        ? `This template takes at least ${whole(fewestPainters)} painters.`
        : droplets && (level ?? 0) > MAX_LEVEL
          ? `Painters’ level goes up to ${whole(MAX_LEVEL)}, past a century of painting.`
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
      counted = `${whole(opaque)} pixels in ${file.name}`
    } catch {
      counted = `This browser can’t read ${file.name} as an image.`
    }
  }
</script>

<ToolPage
  title="Template finish time"
  lede="How long a group of painters takes to finish a template, from how many paint and how often."
  description="Work out how long a Wplace template takes to finish: enter its pixels, your painters and how often they paint, with or without flags, and spending droplets or not."
  path="/tools/finish-time/"
>
  <form class="flex flex-col gap-6" onsubmit={(event) => event.preventDefault()}>
    <div class="grid gap-6 sm:grid-cols-2">
      <label class="flex flex-col gap-2">
        Pixels left to paint
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" max={MAP_PIXELS} step="1" bind:value={pixels} />
      </label>
      <label class="flex flex-col gap-2">
        Painters
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min={fewestPainters > 1 ? fewestPainters : 0} step="1" bind:value={painters} onchange={enoughPainters} />
      </label>
    </div>

    <div class="flex flex-col gap-2">
      <label class="self-start has-focus-visible:outline-2 has-focus-visible:outline-accent">
        <span class="pixel-button inline-flex cursor-pointer items-center">Count from a template image</span>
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
        How often they paint
        <span class="text-muted">
          {pace !== FULL_PACE
            ? `${pace}% of their charges`
            : flags
              ? `Every charge, ${FLAG_BATCH} at a time`
              : 'Every charge, as soon as it’s back'}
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
        Everyone owns the flags for the template’s regions
        <span class="text-muted">
          A flag gives back {FLAG_RECOVERY * 100}% of the charges you spend at once in its region,
          rounded down, so painters paint {FLAG_BATCH} at a time.
        </span>
      </span>
    </label>

    <label class="flex items-start gap-3">
      <span class="mt-1 flex"><Checkbox checked={droplets} onChange={(checked) => (droplets = checked)} /></span>
      <span class="flex flex-col gap-1">
        Everyone spends their droplets on paint charges
        <span class="text-muted">
          Each pixel earns {DROPLETS_PER_PIXEL} droplet and each level {DROPLETS_PER_LEVEL}, and
          {PAINT_CHARGES_PACK.droplets} droplets buy {PAINT_CHARGES_PACK.charges} charges.
        </span>
      </span>
    </label>

    {#if droplets}
      <div class="grid gap-6 sm:grid-cols-2">
        <label class="flex flex-col gap-2">
          Painters’ level
          <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="1" max={MAX_LEVEL} step="1" bind:value={level} />
        </label>
      </div>
    {/if}
  </form>

  <output class="panel flex flex-col gap-3 p-6" aria-live="polite">
    {#if limit}
      <span>{limit}</span>
    {:else}
      <span class="text-muted">{left === 0 ? 'Done' : 'Finished in'}</span>
      <span class="text-xl">{left === 0 ? 'Nothing left to paint' : duration(ms)}</span>
      {#if left > 0 && perHour === 0}
        <span class="text-muted">Nobody is painting.</span>
      {:else if left > 0}
        {#if finish}<span>Around {finish}</span>{/if}
        <span class="text-muted">The group paints {whole(perHour)} pixels an hour.</span>
      {/if}
    {/if}
  </output>

  <p class="text-muted">
    Each painter gets a charge back every {CHARGE_COOLDOWN_MS / 1000} seconds, so painting every charge
    as soon as it’s back is {whole(HOUR_MS / CHARGE_COOLDOWN_MS)} pixels an hour. The time leaves out
    charges and droplets painters have already saved up.
  </p>
</ToolPage>
