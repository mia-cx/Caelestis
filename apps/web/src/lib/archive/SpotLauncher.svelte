<script lang="ts">
  import { buildArchiveUrl, FEATURED_SPOTS, parseArchiveInput, type FeaturedSpot } from './data.js'

  let input = $state('')
  let selectedId = $state<string>('world')
  let touched = $state(false)

  const parsedInput = $derived(parseArchiveInput(input))
  const featured = $derived(FEATURED_SPOTS.find((item) => item.id === selectedId) ?? FEATURED_SPOTS[0])
  const hasText = $derived(input.trim().length > 0)
  const invalid = $derived(touched && hasText && !parsedInput)

  const targetSpot = $derived(hasText ? parsedInput : featured.spot)
  const destinationUrl = $derived(buildArchiveUrl(targetSpot))
  const buttonLabel = $derived(
    hasText && parsedInput
      ? `Open ${parsedInput.lat.toFixed(2)}, ${parsedInput.lng.toFixed(2)} in the archive`
      : selectedId === 'world'
        ? 'Open archive.caelest.is'
        : `Open ${featured.name} in the archive`,
  )

  function pickSpot(spot: FeaturedSpot) {
    selectedId = spot.id
    input = ''
    touched = false
  }

  function onSubmit(event: SubmitEvent) {
    event.preventDefault()
    touched = true
    if (hasText && !parsedInput) return
    window.open(destinationUrl, '_blank', 'noopener')
  }
</script>

<div class="launcher">
  <div class="spots" role="group" aria-label="Quick places in the archive">
    {#each FEATURED_SPOTS as spot (spot.id)}
      <button
        type="button"
        class="spot-btn"
        aria-pressed={!hasText && selectedId === spot.id}
        onclick={() => pickSpot(spot)}
      >
        <span class="spot-name">{spot.name}</span>
        <span class="spot-detail">{spot.detail}</span>
      </button>
    {/each}
  </div>

  <form class="jump-form" onsubmit={onSubmit} novalidate>
    <label for="archive-spot-input" class="input-label">
      Paste coordinates or a link from Wplace, OpenStreetMap, or Google Maps
    </label>
    <div class="input-row">
      <input
        id="archive-spot-input"
        type="text"
        bind:value={input}
        placeholder="35.0116, 135.7681 or https://wplace.live/?lat=..."
        autocomplete="off"
        spellcheck="false"
        aria-invalid={invalid}
        aria-describedby="archive-spot-feedback"
        oninput={() => (touched = true)}
      />
      {#if hasText && !parsedInput}
        <button type="submit" class="action launch-btn">Open link</button>
      {:else}
        <a class="action launch-btn" href={destinationUrl} target="_blank" rel="noopener">
          {buttonLabel}
        </a>
      {/if}
    </div>

    <p id="archive-spot-feedback" class="feedback" class:error={invalid} aria-live="polite">
      {#if invalid}
        Could not read coordinates from that input. Try a pair like 35.0116, 135.7681 or a full map URL.
      {:else}
        Destination: <code>{destinationUrl}</code>
      {/if}
    </p>
  </form>
</div>

<style>
  .launcher {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .spots {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(11.5rem, 1fr));
    gap: 0.75rem;
  }

  .spot-btn {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.25rem;
    padding: 0.875rem 1rem;
    border: 0;
    background: var(--surface);
    color: var(--text);
    text-align: left;
    cursor: pointer;
    clip-path: var(--pixel-btn-outer);
    --spot-ring: var(--rule);
    transition: background-color 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .spot-btn::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--spot-ring);
    clip-path: var(--pixel-btn-ring);
  }

  .spot-btn:hover {
    --spot-ring: var(--muted);
  }

  .spot-btn[aria-pressed='true'] {
    --spot-ring: #5fb3a8;
    background: color-mix(in oklab, #5fb3a8 12%, var(--surface));
  }

  .spot-name {
    font-size: 1.125rem;
    line-height: 1.5rem;
  }

  .spot-detail {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    line-height: 1.125rem;
    color: var(--muted);
  }

  .jump-form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding-top: 0.5rem;
  }

  .input-label {
    color: var(--text);
    font-size: 1rem;
    line-height: 1.5rem;
  }

  .input-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: stretch;
  }

  input[type='text'] {
    flex: 1 1 20rem;
    min-width: 0;
    min-height: 3rem;
    padding: 0 1rem;
    background: var(--surface);
    border: var(--ui-px) solid var(--rule);
    color: var(--text);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.9375rem;
    line-height: 1.5rem;
  }

  input[type='text']::placeholder {
    color: var(--muted);
  }

  input[type='text'][aria-invalid='true'] {
    border-color: var(--no);
  }

  .launch-btn {
    border: 0;
    background: #5fb3a8;
    color: #10201e;
    cursor: pointer;
    justify-content: center;
    white-space: nowrap;
  }

  .launch-btn:hover {
    background: color-mix(in oklab, #5fb3a8 88%, white);
  }

  .feedback {
    min-height: 1.5rem;
    font-size: 0.9375rem;
    line-height: 1.5rem;
    color: var(--muted);
    overflow-wrap: anywhere;
  }

  .feedback code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.875rem;
    color: #5fb3a8;
  }

  .feedback.error {
    color: var(--no);
  }

  @media (prefers-reduced-motion: reduce) {
    .spot-btn {
      transition: none;
    }
  }
</style>
