<script lang="ts">
  import {
    CHARGE_COOLDOWN_MS,
    chargesToWait,
    DAY_OF_CHARGES,
    DROPLETS_PER_LEVEL,
    DROPLETS_PER_PIXEL,
    type DropletSpend,
    FLAG_RECOVERY,
    levelAt,
    MAX_CHARGES_PER_LEVEL,
    pixelsForLevel,
  } from '@caelestis/shared'
  import { Checkbox, Choices } from '@caelestis/ui'
  import { duration, whole } from '#lib/tools/format.js'
  import ToolPage from '#lib/tools/ToolPage.svelte'

  const PERCENT = 100
  /** Further than anyone plans, and spending droplets works through every level on the way. */
  const MAX_LEVELS_AHEAD = 100_000
  /** Past any painter, and where pixel counts stay exact whole numbers. */
  const MAX_PAINTED = 1_000_000_000_000
  const SPENDS = [
    { id: 'none', label: 'None', detail: 'Every droplet is kept.' },
    {
      id: 'realistic',
      label: 'Realistic',
      detail: `A flag first if you don’t own one, then max charges up to a day’s worth (${whole(DAY_OF_CHARGES)}), then paint charges.`,
    },
    { id: 'optimal', label: 'Optimal', detail: 'Paint charges, after a flag if buying one first gets you there sooner.' },
  ] as const satisfies readonly { id: DropletSpend; label: string; detail: string }[]

  let painted = $state<number | null>(0)
  let goal = $state<number | null>(null)
  let flag = $state(false)
  let spend = $state<(typeof SPENDS)[number]['id']>('none')

  const pixels = $derived(Math.min(MAX_PAINTED, Math.max(0, Math.round(painted ?? 0))))
  const level = $derived(levelAt(pixels))
  const reached = $derived(Math.floor(level))
  /** The goal typed, or the next level when it's empty or already reached. */
  const target = $derived(
    Math.min(reached + MAX_LEVELS_AHEAD, Math.max(reached + 1, Math.floor(goal ?? 0))),
  )
  const toGo = $derived(pixelsForLevel(target) - pixels)
  const progress = $derived(
    Math.floor(
      ((pixels - pixelsForLevel(reached)) / (pixelsForLevel(reached + 1) - pixelsForLevel(reached))) *
        PERCENT,
    ),
  )
  const levels = $derived(target - reached)
  /** The limit a field breaks, shown in place of the answer. */
  const limit = $derived(
    (painted ?? 0) > MAX_PAINTED
      ? `Pixels painted goes up to ${whole(MAX_PAINTED)}.`
      : (goal ?? 0) > reached + MAX_LEVELS_AHEAD
        ? `Goal level goes up to ${whole(reached + MAX_LEVELS_AHEAD)}.`
        : null,
  )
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
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" max={MAX_PAINTED} step="1" bind:value={painted} />
        <span class="text-muted">On your Wplace profile.</span>
      </label>
      <label class="flex flex-col gap-2">
        Goal level
        <input
          class="caelestis-field min-h-11 px-3 text-text tabular-nums"
          type="number"
          inputmode="numeric"
          min={reached + 1}
          max={reached + MAX_LEVELS_AHEAD}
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

    <div class="flex flex-col gap-2">
      Droplets spent
      <!-- The library's choices are sized for Wplace's 11px type; scaled, they meet the copy's 18px. -->
      <div class="self-start [zoom:calc(18/11)]">
        <Choices label="Droplets spent" options={SPENDS} active={spend} onChoose={(id) => (spend = id)} />
      </div>
      <span class="text-muted">{SPENDS.find((option) => option.id === spend)?.detail}</span>
    </div>
  </form>

  <output class="panel flex flex-col gap-3 p-6" aria-live="polite">
    {#if limit}
      <span>{limit}</span>
    {:else}
      <span class="text-muted">Level {reached}, {progress}% of the way to {reached + 1}</span>
      <span class="text-xl">{whole(toGo)} pixels to level {target}</span>
      <span>
        {duration(chargesToWait(toGo, { painted: pixels, flag, spend }) * CHARGE_COOLDOWN_MS)}
        painting every charge as soon as it’s back
      </span>
      <span class="text-muted">
        On the way: {whole(toGo * DROPLETS_PER_PIXEL + levels * DROPLETS_PER_LEVEL)} droplets and
        {levels * MAX_CHARGES_PER_LEVEL} more max charges.
      </span>
    {/if}
  </output>

  <p class="text-muted">
    Every level adds {MAX_CHARGES_PER_LEVEL} max charges and {DROPLETS_PER_LEVEL} droplets, and every
    pixel painted earns {DROPLETS_PER_PIXEL} droplet. The time leaves out charges and droplets you’ve
    already saved up, and max charges you’ve bought.
  </p>
</ToolPage>
