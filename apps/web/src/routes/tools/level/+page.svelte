<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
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
  const SPENDS = $derived([
    { id: 'none', label: m.level_spend_none(), detail: m.level_spend_none_detail() },
    {
      id: 'realistic',
      label: m.level_spend_realistic(),
      detail: m.level_spend_realistic_detail({ charges: whole(DAY_OF_CHARGES) }),
    },
    { id: 'optimal', label: m.level_spend_optimal(), detail: m.level_spend_optimal_detail() },
  ] as const satisfies readonly { id: DropletSpend; label: string; detail: string }[])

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
      ? m.level_limit_pixels({ max: whole(MOST_PIXELS_PAINTED) })
      : (goal ?? 0) > MAX_GOAL
        ? m.level_limit_goal({ max: whole(MAX_GOAL) })
        : spend === 'realistic' && maxCharges !== null && maxCharges < levelMaxCharges
          ? m.level_limit_charges({ level: whole(reached), charges: whole(levelMaxCharges) })
          : null,
  )
</script>

<ToolPage
  title={m.feature_level_calculator()}
  lede={m.level_lede()}
  description={m.level_description()}
  path="/tools/level/"
>
  <form class="flex flex-col gap-6" onsubmit={(event) => event.preventDefault()}>
    <div class="grid gap-6 sm:grid-cols-2">
      <label class="flex flex-col gap-2">
        {m.level_pixels_painted()}
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" max={MOST_PIXELS_PAINTED} step="1" bind:value={painted} />
        <span class="text-muted">{m.level_on_profile()}</span>
      </label>
      <label class="flex flex-col gap-2">
        {m.level_goal_level()}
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
        {m.level_flag()}
        <span class="text-muted">
          {m.level_flag_hint({ percent: FLAG_RECOVERY * PERCENT, batch: FLAG_BATCH })}
        </span>
      </span>
    </label>

    <div class="flex flex-col gap-2">
      {m.level_droplets_spent()}
      <!-- The library's choices are sized for Wplace's 11px type; scaled, they meet the copy's 18px. -->
      <div class="self-start [zoom:calc(18/11)]">
        <Choices label={m.level_droplets_spent()} options={SPENDS} active={spend} onChoose={(id) => (spend = id)} />
      </div>
      <span class="text-muted">{SPENDS.find((option) => option.id === spend)?.detail}</span>
    </div>

    {#if spend === 'realistic'}
      <div class="grid gap-6 sm:grid-cols-2">
        <label class="flex flex-col gap-2">
          {m.level_current_max_charges()}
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
      <span class="text-muted">{m.level_progress({ level: whole(reached), percent: progress, next: whole(reached + 1) })}</span>
      <span class="text-xl">{m.level_pixels_to({ pixels: whole(toGo), level: whole(target) })}</span>
      <span>
        {m.level_time({
          duration: duration(chargesToWait(toGo, { ...start, spend }) * CHARGE_COOLDOWN_MS),
          batch: FLAG_BATCH,
          how: flag ? 'flag' : spend === 'none' ? 'every' : 'buying',
        })}
      </span>
      <span class="text-muted">
        {m.level_on_the_way({
          droplets: whole(toGo * DROPLETS_PER_PIXEL + levels * DROPLETS_PER_LEVEL),
          charges: whole(levels * MAX_CHARGES_PER_LEVEL),
        })}
      </span>
    {/if}
  </output>

  <p class="text-muted">
    {m.level_note({
      charges: MAX_CHARGES_PER_LEVEL,
      droplets: DROPLETS_PER_LEVEL,
      perPixel: DROPLETS_PER_PIXEL,
    })}
  </p>
</ToolPage>
