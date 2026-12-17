<script lang="ts">
  import {
    CHARGE_COOLDOWN_MS,
    chargesToWait,
    DAY_OF_CHARGES,
    DROPLETS_PER_LEVEL,
    DROPLETS_PER_PIXEL,
    type DropletSpend,
    FLAG_BATCH,
    FLAG_RECOVERY,
    levelAt,
    MAX_CHARGES_PER_LEVEL,
    maxChargesAt,
    MOST_PIXELS_PAINTED,
    pixelsForLevel,
  } from '@caelestis/shared'
  import { Checkbox, Choices } from '@caelestis/ui'
  import { duration, whole } from '#lib/tools/format.js'
  import ToolPage from '#lib/tools/ToolPage.svelte'

  const PERCENT = 100
  /** The level after a century of painting, so one past anyone who has painted the most. */
  const MAX_GOAL = Math.floor(levelAt(MOST_PIXELS_PAINTED)) + 1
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
  let maxCharges = $state<number | null>(null)

  const pixels = $derived(Math.min(MOST_PIXELS_PAINTED, Math.max(0, Math.round(painted ?? 0))))
  const level = $derived(levelAt(pixels))
  const reached = $derived(Math.floor(level))
  /** The goal typed, or the next level when it's empty or already reached. */
  const target = $derived(Math.min(MAX_GOAL, Math.max(reached + 1, Math.floor(goal ?? 0))))
  const toGo = $derived(pixelsForLevel(target) - pixels)
  const progress = $derived(
    Math.floor(
      ((pixels - pixelsForLevel(reached)) / (pixelsForLevel(reached + 1) - pixelsForLevel(reached))) *
        PERCENT,
    ),
  )
  const levels = $derived(target - reached)
  /** What the level gives with none bought, and so the fewest max charges anyone holds there. */
  const levelMaxCharges = $derived(maxChargesAt(reached))
  /** Only Realistic buys max charges, so only it asks how many are held. */
  const start = $derived({
    painted: pixels,
    flag,
    maxCharges:
      spend === 'realistic' && maxCharges !== null
        ? Math.max(levelMaxCharges, Math.floor(maxCharges))
        : undefined,
  })
  /** The limit a field breaks, shown in place of the answer. */
  const limit = $derived(
    (painted ?? 0) > MOST_PIXELS_PAINTED
      ? `Pixels painted goes up to ${whole(MOST_PIXELS_PAINTED)}, past a century of painting.`
      : (goal ?? 0) > MAX_GOAL
        ? `Goal level goes up to ${whole(MAX_GOAL)}, past a century of painting.`
        : spend === 'realistic' && maxCharges !== null && maxCharges < levelMaxCharges
          ? `Level ${whole(reached)} holds at least ${whole(levelMaxCharges)} max charges.`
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
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" max={MOST_PIXELS_PAINTED} step="1" bind:value={painted} />
        <span class="text-muted">On your Wplace profile.</span>
      </label>
      <label class="flex flex-col gap-2">
        Goal level
        <input
          class="caelestis-field min-h-11 px-3 text-text tabular-nums"
          type="number"
          inputmode="numeric"
          min={reached + 1}
          max={MAX_GOAL}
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
          A flag gives back {FLAG_RECOVERY * PERCENT}% of the charges you spend at once in its
          region, rounded down, so you paint {FLAG_BATCH} at a time.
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

    {#if spend === 'realistic'}
      <div class="grid gap-6 sm:grid-cols-2">
        <label class="flex flex-col gap-2">
          Current max charges
          <input
            class="caelestis-field min-h-11 px-3 text-text tabular-nums"
            type="number"
            inputmode="numeric"
            min={levelMaxCharges}
            step="1"
            placeholder={String(levelMaxCharges)}
            bind:value={maxCharges}
          />
        </label>
      </div>
    {/if}
  </form>

  <output class="panel flex flex-col gap-3 p-6" aria-live="polite">
    {#if limit}
      <span>{limit}</span>
    {:else}
      <span class="text-muted">Level {whole(reached)}, {progress}% of the way to {whole(reached + 1)}</span>
      <span class="text-xl">{whole(toGo)} pixels to level {whole(target)}</span>
      <span>
        {duration(chargesToWait(toGo, { ...start, spend }) * CHARGE_COOLDOWN_MS)}
        {flag
          ? `painting ${FLAG_BATCH} charges at a time as they come back`
          : spend === 'none'
            ? 'painting every charge as soon as it’s back'
            : `painting every charge as it comes back, ${FLAG_BATCH} at a time once you own the flag`}
      </span>
      <span class="text-muted">
        On the way: {whole(toGo * DROPLETS_PER_PIXEL + levels * DROPLETS_PER_LEVEL)} droplets and
        {whole(levels * MAX_CHARGES_PER_LEVEL)} more max charges.
      </span>
    {/if}
  </output>

  <p class="text-muted">
    Every level adds {MAX_CHARGES_PER_LEVEL} max charges and {DROPLETS_PER_LEVEL} droplets, and every
    pixel painted earns {DROPLETS_PER_PIXEL} droplet. The time leaves out charges and droplets you’ve
    already saved up.
  </p>
</ToolPage>
