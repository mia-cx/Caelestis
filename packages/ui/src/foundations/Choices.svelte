<script lang="ts" generics="Id extends string">
  /**
   * A row of bevelled buttons choosing one of a few options: words, or 32-pixel pictures of
   * themselves (`path` is a 16-unit SVG path), each named in its tooltip.
   */
  let {
    label,
    options,
    active,
    disabled = false,
    onChoose,
  }: {
    label: string
    /** `title` names a word option in full, for a short label such as "S". */
    options: readonly {
      readonly id: Id
      readonly label: string
      readonly title?: string
      readonly path?: string
      readonly disabled?: boolean
    }[]
    active: Id
    disabled?: boolean
    onChoose: (id: Id) => void
  } = $props()
</script>

<div class="choices" role="group" aria-label={label}>
  {#each options as option (option.id)}
    <button
      type="button"
      class="choice caelestis-bevel"
      class:icon={option.path !== undefined}
      class:active={option.id === active}
      class:unavailable={option.disabled === true}
      aria-pressed={option.id === active}
      aria-label={option.path === undefined ? option.title : option.label}
      title={option.path === undefined ? option.title : option.label}
      disabled={disabled || option.disabled === true}
      onclick={() => { if (option.id !== active) onChoose(option.id) }}
    >
      {#if option.path === undefined}{option.label}{:else}<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d={option.path} /></svg>{/if}
    </button>
  {/each}
</div>

<style>
  .choices { display: flex; align-items: center; gap: 0.25rem; }
  .choice { --button-base-colour: var(--caelestis-raised-surface); --button-colour: var(--button-base-colour); display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; block-size: 1.5rem; padding-inline: 0.5rem; border: var(--caelestis-border-width) solid color-mix(in oklab, var(--button-colour), #000 calc(var(--caelestis-depth) * 5%)); border-radius: var(--caelestis-radius); outline-color: var(--button-colour); background: var(--button-colour); color: var(--caelestis-text); box-shadow: 0 0.5px 0 0.5px oklch(100% 0 0 / calc(var(--caelestis-depth) * 6%)) inset, 0 3px 2px -2px color-mix(in oklab, var(--button-colour) calc(var(--caelestis-depth) * 30%), transparent); font: 600 0.6875rem/1 var(--caelestis-font); cursor: pointer; }
  /* As large as the pixel preset buttons, so pictures read as one set. */
  .choice.icon { inline-size: 2rem; block-size: 2rem; padding: 0; }
  svg { inline-size: 1rem; block-size: 1rem; }
  .choice.active { --button-base-colour: var(--caelestis-primary); color: var(--caelestis-primary-content); box-shadow: none; }
  @media (hover: hover) { .choice:hover { --button-colour: color-mix(in oklab, var(--button-base-colour), #000 7%); } }
  .choice:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  .choice:disabled { pointer-events: none; cursor: not-allowed; }
  .choice.unavailable { opacity: 0.4; }
</style>
