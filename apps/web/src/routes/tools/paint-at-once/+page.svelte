<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import {
    BRAZIL_PRICE_MULTIPLIER,
    DROPLET_PACKS,
    PAINT_CHARGES_PACK,
    paintAtOnce,
    STARTING_MAX_CHARGES,
  } from '@caelestis/shared'
  import { duration, whole } from '#lib/tools/format.js'
  import ToolPage from '#lib/tools/ToolPage.svelte'

  const CENTS = 100
  const ALL_BOUGHT = 100
  const dollars = new Intl.NumberFormat('en', { style: 'currency', currency: 'USD' })
  const reais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

  let pixels = $state<number | null>(10_000)
  let maxCharges = $state<number | null>(null)
  let droplets = $state<number | null>(null)
  /** The percentage of the charges past max charges that are bought; the rest are waited for. */
  let boughtPercent = $state(ALL_BOUGHT)

  const count = (value: number | null): number => Math.max(0, Math.floor(value ?? 0))
  // A blank max charges is a new account's: every account holds at least that many.
  const held = $derived({
    maxCharges: count(maxCharges ?? STARTING_MAX_CHARGES),
    droplets: count(droplets),
  })
  const buy = $derived(paintAtOnce(count(pixels), held, boughtPercent / ALL_BOUGHT))
  const pastMax = $derived(count(pixels) > held.maxCharges)
  /** The wait when nothing is bought. */
  const waitOnly = $derived(paintAtOnce(count(pixels), held, 0).waitMs)
  const bought = $derived(
    buy.packs.flatMap((packs, index) => (packs > 0 ? [{ packs, ...DROPLET_PACKS[index]! }] : [])),
  )
  const leftOver = $derived(
    bought.reduce((sum, pack) => sum + pack.packs * pack.droplets, 0) - buy.droplets,
  )
</script>

<ToolPage
  title={m.paint_at_once_title()}
  description={m.paint_at_once_description()}
  path="/tools/paint-at-once/"
>
  <form class="flex flex-col gap-6" onsubmit={(event) => event.preventDefault()}>
    <label class="flex flex-col gap-2">
      {m.paint_at_once_pixels()}
      <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" step="1" bind:value={pixels} />
    </label>
    <div class="grid gap-6 sm:grid-cols-2">
      <label class="flex flex-col gap-2">
        {m.paint_at_once_max_charges()}
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" step="1" placeholder={String(STARTING_MAX_CHARGES)} bind:value={maxCharges} />
      </label>
      <label class="flex flex-col gap-2">
        {m.paint_at_once_droplets()}
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" step="1" placeholder="0" bind:value={droplets} />
      </label>
    </div>
    {#if pastMax}
      <label class="flex flex-col gap-2">
        <span class="flex flex-wrap justify-between gap-x-4">
          {m.paint_at_once_split()}
          <span class="text-muted">
            {boughtPercent === ALL_BOUGHT
              ? m.paint_at_once_split_all()
              : boughtPercent === 0
                ? m.paint_at_once_split_none()
                : m.paint_at_once_split_value({ percent: boughtPercent })}
          </span>
        </span>
        <input
          class="caelestis-slider w-full"
          type="range"
          min="0"
          max={ALL_BOUGHT}
          step="5"
          style:--fill="{boughtPercent}%"
          bind:value={boughtPercent}
        />
      </label>
    {/if}
  </form>

  <output class="panel flex flex-col gap-3 p-6" aria-live="polite">
    {#if !pastMax}
      <span class="text-xl">{m.paint_at_once_nothing()}</span>
      <span class="text-muted">{m.paint_at_once_wait()}</span>
    {:else}
      <span class="text-xl">
        {buy.cents === 0 ? m.paint_at_once_free() : dollars.format(buy.cents / CENTS)}
      </span>
      {#if buy.waitMs > 0}
        <span>{m.paint_at_once_wait_for({ time: duration(buy.waitMs) })}</span>
      {/if}
      {#if buy.cents > 0}
        <span class="text-muted">
          {m.paint_at_once_brazil({ price: reais.format((buy.cents * BRAZIL_PRICE_MULTIPLIER) / CENTS) })}
        </span>
      {/if}
      {#if bought.length > 0}
        <ul class="flex flex-col gap-1">
          {#each bought as pack (pack.droplets)}
            <li class="tabular-nums">
              {m.paint_at_once_pack({
                count: whole(pack.packs),
                droplets: whole(pack.droplets),
                price: dollars.format(pack.cents / CENTS),
              })}
            </li>
          {/each}
        </ul>
      {/if}
      {#if buy.chargePacks > 0}
        {@const charges = { packs: whole(buy.chargePacks), charges: PAINT_CHARGES_PACK.charges }}
        <span class="text-muted">
          {leftOver > 0
            ? m.paint_at_once_buys({ ...charges, left: whole(leftOver) })
            : m.paint_at_once_buys_exact(charges)}
        </span>
        <span>{m.paint_at_once_without_droplets({ time: duration(waitOnly) })}</span>
      {/if}
    {/if}
  </output>

  <p class="text-muted">{m.paint_at_once_note({ multiplier: BRAZIL_PRICE_MULTIPLIER })}</p>
</ToolPage>
