<script lang="ts">
  let { checked, disabled = false, onChange }: {
    checked: boolean
    disabled?: boolean
    onChange: (checked: boolean) => void
  } = $props()
</script>

<input class="checkbox" type="checkbox" {checked} {disabled} onchange={(event) => onChange(event.currentTarget.checked)} />

<style>
  /* DaisyUI's checkbox-sm/checkbox-primary look, drawn from Caelestis tokens alone. */
  .checkbox {
    --input-color: var(--caelestis-primary);
    --size: 1.25rem;
    box-sizing: border-box;
    appearance: none;
    display: inline-block;
    position: relative;
    flex-shrink: 0;
    vertical-align: middle;
    width: var(--size);
    height: var(--size);
    margin: 0;
    padding: 0.1875rem;
    border: var(--caelestis-border-width) solid var(--input-color);
    border-radius: var(--caelestis-radius);
    background-color: transparent;
    color: var(--caelestis-primary-content);
    box-shadow: 0 1px oklch(0% 0 0 / calc(var(--caelestis-depth) * 0.1)) inset;
    cursor: pointer;
    transition: background-color 200ms, box-shadow 200ms;
  }
  .checkbox::before {
    content: '';
    display: block;
    width: 100%;
    height: 100%;
    background-color: currentColor;
    box-shadow: 0 3px oklch(100% 0 0 / calc(var(--caelestis-depth) * 0.1)) inset;
    clip-path: polygon(20% 100%, 20% 80%, 50% 80%, 50% 80%, 70% 80%, 70% 100%);
    opacity: 0;
    rotate: 45deg;
    transition: clip-path 300ms 100ms, opacity 100ms 100ms;
  }
  .checkbox:checked {
    background-color: var(--input-color);
    box-shadow: 0 8px 0 -4px oklch(100% 0 0 / calc(var(--caelestis-depth) * 0.1)) inset, 0 1px oklch(0% 0 0 / calc(var(--caelestis-depth) * 0.1));
  }
  .checkbox:checked::before { clip-path: polygon(20% 100%, 20% 80%, 50% 80%, 50% 0%, 70% 0%, 70% 100%); opacity: 1; }
  .checkbox:focus-visible { outline: 2px solid var(--input-color); outline-offset: 2px; }
  .checkbox:disabled { cursor: not-allowed; opacity: 0.2; }
  @media (prefers-reduced-motion: reduce) { .checkbox, .checkbox::before { transition: none; } }
  @media (forced-colors: active) {
    .checkbox { border-color: ButtonText; }
    .checkbox:checked { background: Highlight; }
    .checkbox:checked::before { background: HighlightText; }
  }

  /* Pixel chrome: Wplace's .checkbox — field-shaded square, primary with sunken shade when on.
     It applies under a pixel shadow host, or under a `data-caelestis-style="pixel"` ancestor in a
     page's own DOM, as on the product site. A dark host whose ink sinks into its paper sets
     --caelestis-checkbox-frame so the empty box still shows. */
  :host([data-caelestis-style='pixel']) .checkbox, :global([data-caelestis-style='pixel']) .checkbox {
    border: 2px solid var(--caelestis-checkbox-frame, var(--caelestis-pixel-ink));
    border-radius: 0;
    background: var(--caelestis-surface);
    box-shadow: inset 3px 3px 0 var(--caelestis-pixel-field-shade);
  }
  :host([data-caelestis-style='pixel']) .checkbox::before, :global([data-caelestis-style='pixel']) .checkbox::before { border-radius: 0; }
  :host([data-caelestis-style='pixel']) .checkbox:checked, :global([data-caelestis-style='pixel']) .checkbox:checked {
    background: var(--caelestis-primary);
    box-shadow: inset 3px 3px 0 var(--caelestis-pixel-primary-shade);
  }
  :host([data-caelestis-style='pixel']) .checkbox:focus-visible, :global([data-caelestis-style='pixel']) .checkbox:focus-visible {
    outline: 2px solid var(--caelestis-primary);
    outline-offset: 2px;
  }
  @media (forced-colors: active) {
    :host([data-caelestis-style='pixel']) .checkbox, :global([data-caelestis-style='pixel']) .checkbox { border-color: CanvasText; background: Canvas; box-shadow: none; }
    :host([data-caelestis-style='pixel']) .checkbox:checked, :global([data-caelestis-style='pixel']) .checkbox:checked { background: Highlight; box-shadow: none; }
  }
</style>
