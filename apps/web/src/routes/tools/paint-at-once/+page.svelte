<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import {
    BRAZIL_PRICE_MULTIPLIER,
    DROPLET_PACKS,
    PAINT_CHARGES_PACK,
    paintAtOnce,
    STARTING_MAX_CHARGES,
  } from '@caelestis/shared'
  import { whole } from '#lib/tools/format.js'
  import ToolPage from '#lib/tools/ToolPage.svelte'

  const CENTS = 100
  const dollars = new Intl.NumberFormat('en', { style: 'currency', currency: 'USD' })
  const reais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

  let pixels = $state<number | null>(10_000)
  let maxCharges = $state<number | null>(null)
  let droplets = $state<number | null>(null)

  const count = (value: number | null): number => Math.max(0, Math.floor(value ?? 0))
  const buy = $derived(
    // A blank max charges is a new account's: every account holds at least that many.
    paintAtOnce(count(pixels), {
      maxCharges: count(maxCharges ?? STARTING_MAX_CHARGES),
      droplets: count(droplets),
    }),
  )
  const bought = $derived(
    buy.packs.flatMap((packs, index) => (packs > 0 ? [{ packs, ...DROPLET_PACKS[index]! }] : [])),
  )
  const leftOver = $derived(
    bought.reduce((sum, pack) => sum + pack.packs * pack.droplets, 0) - buy.droplets,
  )
</script>

<ToolPage
  title={m.paint_at_once_title()}
  lede={m.paint_at_once_lede()}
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
        <span class="text-muted">{m.paint_at_once_max_charges_hint()}</span>
      </label>
      <label class="flex flex-col gap-2">
        {m.paint_at_once_droplets()}
        <input class="caelestis-field min-h-11 px-3 text-text tabular-nums" type="number" inputmode="numeric" min="0" step="1" placeholder="0" bind:value={droplets} />
      </label>
    </div>
  </form>

  <output class="panel flex flex-col gap-3 p-6" aria-live="polite">
    {#if buy.chargePacks === 0}
      <span class="text-xl">{m.paint_at_once_nothing()}</span>
      <span class="text-muted">{m.paint_at_once_wait()}</span>
    {:else if buy.cents === 0}
      <span class="text-xl">{m.paint_at_once_nothing()}</span>
      <span class="text-muted">
        {m.paint_at_once_spend_held({
          droplets: whole(buy.chargePacks * PAINT_CHARGES_PACK.droplets),
          packs: whole(buy.chargePacks),
          charges: PAINT_CHARGES_PACK.charges,
        })}
      </span>
    {:else}
      <span class="text-muted">{m.paint_at_once_cheapest()}</span>
      <span class="text-xl">{dollars.format(buy.cents / CENTS)}</span>
      <span>{m.paint_at_once_brazil({ price: reais.format((buy.cents * BRAZIL_PRICE_MULTIPLIER) / CENTS) })}</span>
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
      <span class="text-muted">
        {m.paint_at_once_buys({
          packs: whole(buy.chargePacks),
          charges: PAINT_CHARGES_PACK.charges,
          droplets: whole(buy.chargePacks * PAINT_CHARGES_PACK.droplets),
          left: whole(leftOver),
        })}
      </span>
    {/if}
  </output>

  <p class="text-muted">{m.paint_at_once_note({ multiplier: BRAZIL_PRICE_MULTIPLIER })}</p>
</ToolPage>
