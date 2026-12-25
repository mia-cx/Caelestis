<script lang="ts">
  /** The selected area's watch, new or edited, or a check of it now. */
  import { untrack } from 'svelte'
  import { fromUtcInput, toUtcInput } from '../export.ts'
  import HintedLabel from '../HintedLabel.svelte'
  import {
    addedRate,
    areaProblem,
    countTiles,
    DAY,
    type Limits,
    PACES,
    paceName,
    problem,
    sizeName,
    type Tiles,
    type WatchInput,
  } from './watches.ts'

  type Props = {
    area: Tiles
    /** The watch being edited; none for a new one. */
    watch: WatchInput | undefined
    limits: Limits | undefined
    /** Unix seconds. */
    now: number
    busy: boolean
    error: string | undefined
    onSave: (watch: WatchInput) => void
    onCheck: () => void
  }

  let { area, watch, limits, now, busy, error, onSave, onCheck }: Props = $props()

  const MINUTE = 60
  const started = untrack(() => watch) ?? {
    name: '',
    every: MINUTE,
    from: untrack(() => Math.floor(now / MINUTE) * MINUTE),
    until: untrack(() => Math.floor(now / MINUTE) * MINUTE) + DAY,
  }
  let name = $state(started.name)
  let every = $state(started.every)
  let from = $state(started.from)
  let until = $state(started.until)

  const paces = $derived(PACES.filter((pace) => pace === every || pace >= (limits?.every ?? 0)))
  const input = $derived<WatchInput>({ ...area, name, every, from, until })
  const wrong = $derived(problem(input, now, limits))

  const fields: Record<string, HTMLInputElement> = {}
</script>

{#snippet timeField(id: string, label: string, value: number, set: (t: number) => void)}
  <label for={id}>{label}</label>
  <span class="when">
    <input
      {id}
      bind:this={fields[id]}
      class="caelestis-field"
      type="datetime-local"
      required
      step="1"
      value={toUtcInput(value * 1000)}
      onchange={(event) => {
        const t = fromUtcInput(event.currentTarget.value)
        if (Number.isFinite(t)) set(Math.floor(t / 1000))
      }}
    />
    {#if id === 'watch-from'}
      <button
        type="button"
        class="secondary now caelestis-bevel"
        onclick={() => {
          set(now)
          // A field cleared by hand still holds its last time, so the state alone may not fill it.
          fields[id].value = toUtcInput(now * 1000)
        }}>Now</button
      >
    {/if}
  </span>
{/snippet}

<form
  onsubmit={(event) => {
    event.preventDefault()
    onSave(input)
  }}
>
  <fieldset class="group scroll" disabled={busy}>
    <div class="settings">
      <label for="watch-name">Name</label>
      <input id="watch-name" class="caelestis-field" type="text" maxlength="80" autocomplete="off" bind:value={name} />
      <HintedLabel
        for="watch-every"
        label="Check every"
        hint="The longest a tile goes unchecked. Tiles that change faster are still checked as often as they need."
      />
      <select id="watch-every" aria-describedby="watch-every-hint" class="caelestis-field" bind:value={every}>
        {#each paces as pace (pace)}<option value={pace}>{paceName(pace)}</option>{/each}
      </select>
      {@render timeField('watch-from', 'From (UTC)', from, (t) => (from = t))}
      {@render timeField('watch-until', 'Until (UTC)', until, (t) => (until = t))}
    </div>
  </fieldset>
  <footer class="group">
    <p class="label">
      {countTiles(area) === 1 ? '1 tile' : sizeName(area)} · adds up to {addedRate(area, every)} requests/s
    </p>
    {#if error || wrong}<p class="error" role="alert">{error ?? wrong}</p>{/if}
    <div class="choices">
      <button class="primary caelestis-bevel" disabled={busy || !!wrong}>
        {watch ? 'Save changes' : 'Watch area'}
      </button>
      {#if !watch}
        <button type="button" class="secondary caelestis-bevel" disabled={busy || !!areaProblem(area, limits)} onclick={onCheck}>
          Check now
        </button>
      {/if}
    </div>
  </footer>
</form>

<style>
  form {
    display: flex;
    flex-direction: column;
    /* Shares the panel's height, so its fields scroll and its buttons stay in sight. */
    flex: 0 1 auto !important;
    min-height: 0;
  }
  .choices {
    display: grid;
    grid-auto-columns: 1fr;
    grid-auto-flow: column;
    gap: 8px;
  }
</style>
