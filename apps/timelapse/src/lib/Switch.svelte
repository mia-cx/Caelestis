<script lang="ts">
  /** A switch (DESIGN.md): a checkbox drawn as a track with a knob that slides right when on.
   * In pixel style it is Wplace's toggle, as @caelestis/ui's Toggle draws it in the extension:
   * an ink-framed well, a square bevelled knob, the primary blue when on. */
  import type { HTMLInputAttributes } from 'svelte/elements'

  let { checked = $bindable(false), ...rest }: Omit<HTMLInputAttributes, 'type' | 'role'> = $props()
</script>

<input type="checkbox" role="switch" bind:checked {...rest} />

<style>
  input {
    appearance: none;
    position: relative;
    flex: none;
    box-sizing: border-box;
    width: 32px;
    height: 18px;
    margin: 0;
    border-radius: 9px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--border);
    cursor: pointer;
    transition: background 120ms ease-out;
  }
  input::before {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--muted);
    transition: transform 120ms ease-out;
  }
  input:checked {
    background: var(--accent);
    box-shadow: none;
  }
  input:checked::before {
    background: var(--background);
    transform: translateX(14px);
  }
  input:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-caelestis-style='pixel']) input {
    width: 34px;
    height: 20px;
    border: 2px solid var(--caelestis-pixel-ink);
    border-radius: 0;
    background: var(--caelestis-pixel-well-shade);
    box-shadow: inset 3px 3px 0 var(--caelestis-pixel-field-shade);
    transition-timing-function: steps(2, end);
  }
  :global([data-caelestis-style='pixel']) input::before {
    box-sizing: border-box;
    top: -2px;
    left: -2px;
    width: 20px;
    height: 20px;
    border: 2px solid var(--caelestis-pixel-ink);
    border-radius: 0;
    background: var(--caelestis-pixel-thumb);
    box-shadow: inset -2px -2px 0 var(--caelestis-pixel-button-shade);
    transition-timing-function: steps(2, end);
  }
  :global([data-caelestis-style='pixel']) input:checked {
    background: var(--caelestis-primary);
    box-shadow: inset 3px 3px 0 var(--caelestis-pixel-primary-shade);
  }
  :global([data-caelestis-style='pixel']) input:checked::before {
    background: var(--caelestis-pixel-thumb);
  }
  @media (prefers-reduced-motion: reduce) {
    input,
    input::before {
      transition: none;
    }
  }
  @media (forced-colors: active) {
    :global([data-caelestis-style='pixel']) input,
    :global([data-caelestis-style='pixel']) input::before {
      border-color: CanvasText;
      background: Canvas;
      box-shadow: none;
    }
    :global([data-caelestis-style='pixel']) input:checked {
      background: Highlight;
    }
  }
</style>
