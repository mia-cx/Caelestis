<script lang="ts">
  import { untrack } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import Modal from '../foundations/Modal.svelte'
  import type { ProgressDatesIntent, ProgressDatesModel } from './model.js'

  let { model, onIntent }: { model: ProgressDatesModel; onIntent?: (intent: ProgressDatesIntent) => void } = $props()
  const emit = (intent: ProgressDatesIntent): void => onIntent?.(intent)
  // The fields start from the saved dates and then belong to the person editing them.
  let start = $state(untrack(() => model.dates.start))
  let end = $state(untrack(() => model.dates.end))
  const save = (event: SubmitEvent): void => {
    event.preventDefault()
    emit({ type: 'save', dates: { start, end } })
  }
</script>

<Modal open={model.open} labelledby="progress-dates-title" describedby="progress-dates-note" onClose={() => emit({ type: 'close' })} onClosed={() => emit({ type: 'closed' })}>
  <form onsubmit={save}>
    <header>
      <h2 id="progress-dates-title">Progress dates</h2>
      <Button label="Close progress dates" kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'close' })}><Icon name="close" /></Button>
    </header>
    <div class="body">
      <strong class="name">{model.name}</strong>
      <div class="dates">
        <label>Start<input class="caelestis-field" type="date" bind:value={start} max={end || undefined} disabled={model.busy} /></label>
        <label>End<input class="caelestis-field" type="date" bind:value={end} min={start || undefined} disabled={model.busy} /></label>
      </div>
      <p id="progress-dates-note" class="note">
        Progress counts only between these dates, in UTC, through the whole end date.
        {model.folder ? 'Templates in this folder use them unless they set their own.' : 'Leave a date empty to use the folder’s.'}
      </p>
      {#if model.error}<p class="error" role="alert">{model.error}</p>{/if}
    </div>
    <footer>
      <Button label="Cancel" disabled={model.busy} onclick={() => emit({ type: 'close' })} />
      <Button label={model.busy ? 'Saving…' : 'Save'} kind="primary" type="submit" disabled={model.busy} />
    </footer>
  </form>
</Modal>

<style>
  header, .body, footer { line-height: 1.45; }
  header, footer { display: flex; align-items: center; gap: 0.75rem; padding: 1rem; }
  header { align-items: start; border-block-end: 1px solid var(--caelestis-border); }
  h2 { margin: 0; flex: 1; font-size: 1.15rem; line-height: 1.3; }
  footer { justify-content: end; border-block-start: 1px solid var(--caelestis-border); }
  .body { display: grid; gap: 1rem; padding: 1rem; }
  .name { overflow-wrap: anywhere; }
  .dates { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: 0.75rem; }
  label { display: grid; gap: 0.375rem; font-weight: 600; }
  input { box-sizing: border-box; inline-size: 100%; min-block-size: 2.5rem; font-weight: normal; }
  p { margin: 0; }
  .note { color: var(--caelestis-muted-text); }
  .error { color: var(--caelestis-danger); overflow-wrap: anywhere; }
</style>
