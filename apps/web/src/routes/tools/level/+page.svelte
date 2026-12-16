<script lang="ts">
  import {
    CHARGE_COOLDOWN_MS,
    DROPLETS_PER_LEVEL,
    DROPLETS_PER_PIXEL,
    FLAG_RECOVERY,
    levelAt,
    MAX_CHARGES_PER_LEVEL,
    pixelsForLevel,
    pixelsPerCharge,
  } from '@caelestis/shared'
  import { Checkbox } from '@caelestis/ui'
  import { duration, whole } from '#lib/tools/format.js'
  import ToolPage from '#lib/tools/ToolPage.svelte'

  const PERCENT = 100

  let painted = $state<number | null>(0)
  let goal = $state<number | null>(null)
  let flag = $state(false)

  const pixels = $derived(Math.max(0, Math.round(painted ?? 0)))
  const level = $derived(levelAt(pixels))
  const reached = $derived(Math.floor(level))
  /** The goal typed, or the next level when it's empty or already reached. */
  const target = $derived(Math.max(reached + 1, Math.floor(goal ?? 0)))
  const toGo = $derived(pixelsForLevel(target) - pixels)
  const progress = $derived(
    Math.floor(
      ((pixels - pixelsForLevel(reached)) / (pixelsForLevel(reached + 1) - pixelsForLevel(reached))) *
        PERCENT,
    ),
  )
  const levels = $derived(target - reached)
</script>

<ToolPage
  title="Level calculator"
  lede="Your Wplace level from the pixels you’ve painted, and what it takes to reach the next."
  description="Wplace level calculator: how many pixels, how long, and how many droplets and max charges until any level."
  path="/tools/level/"
>
  <form class="flex flex-col gap-6" onsubmit={(event) => event.preventDefault()}>
    <div class="grid gap-6 sm:grid-cols-2">
      <label class="flex flex-col gap-2">
        Pixels painted
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" step="1" bind:value={painted} />
        <span class="text-muted">On your Wplace profile.</span>
      </label>
      <label class="flex flex-col gap-2">
        Goal level
        <input
          class="caelestis-field min-h-11 px-3 text-text tabular-nums"
          type="number"
          inputmode="numeric"
          min={reached + 1}
          step="1"
          placeholder={String(reached + 1)}
          bind:value={goal}
        />
      </label>
    </div>

    <label class="flex items-start gap-3">
      <span class="mt-1 flex"><Checkbox checked={flag} onChange={(checked) => (flag = checked)} /></span>
      <span class="flex flex-col gap-1">
        I paint where I own the flag
        <span class="text-muted">
          A flag gives back {FLAG_RECOVERY * PERCENT}% of the charges you spend in its region.
        </span>
      </span>
    </label>
  </form>

  <output class="panel flex flex-col gap-3 p-6" aria-live="polite">
    <span class="text-muted">Level {reached}, {progress}% of the way to {reached + 1}</span>
    <span class="text-xl">{whole(toGo)} pixels to level {target}</span>
    <span>
      {duration((toGo / pixelsPerCharge(flag)) * CHARGE_COOLDOWN_MS)} painting every charge as soon
      as it’s back
    </span>
    <span class="text-muted">
      On the way: {whole(toGo * DROPLETS_PER_PIXEL + levels * DROPLETS_PER_LEVEL)} droplets and
      {levels * MAX_CHARGES_PER_LEVEL} more max charges.
    </span>
  </output>

  <p class="text-muted">
    Every level adds {MAX_CHARGES_PER_LEVEL} max charges and {DROPLETS_PER_LEVEL} droplets, and every
    pixel painted earns {DROPLETS_PER_PIXEL} droplet. The time leaves out charges you’ve already saved
    up.
  </p>
</ToolPage>
