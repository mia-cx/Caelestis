<script lang="ts">
  import type { Snippet } from 'svelte'

  interface Props {
    type?: 'button' | 'submit'
    label: string
    /** The tooltip; an icon-only button shows its label when this is absent. */
    title?: string
    /** `outline` is ghost with a visible frame: a quiet control that is still easy to spot. */
    kind?: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'danger-ghost' | 'ghost' | 'outline'
    size?: 'compact' | 'small' | 'normal'
    pressed?: boolean
    popup?: 'dialog' | 'menu' | undefined
    /** Whether the popup it opens is open, for a button with `popup`. */
    expanded?: boolean | undefined
    /**
     * The id of the popover it opens, so a click on it never light-dismisses that popover first; the
     * caller still shows and hides it, after `event.preventDefault()`.
     */
    popoverTarget?: string | undefined
    disabled?: boolean
    ariaDisabled?: boolean
    iconOnly?: boolean
    /** The rendered `<button>`, for callers that move focus to it. */
    element?: HTMLButtonElement | undefined
    onclick?: (event: MouseEvent) => void
    children?: Snippet
  }

  let {
    type = 'button',
    label,
    title,
    kind = 'default',
    size = 'normal',
    pressed,
    popup,
    expanded,
    popoverTarget,
    disabled = false,
    ariaDisabled = false,
    iconOnly = false,
    element = $bindable(),
    onclick,
    children,
  }: Props = $props()
</script>

<button
  bind:this={element}
  {type}
  class="caelestis-bevel"
  class:icon-only={iconOnly}
  class:compact={size === 'compact'}
  class:small={size === 'small'}
  class:primary={kind === 'primary'}
  class:success={kind === 'success'}
  class:warning={kind === 'warning'}
  class:danger={kind === 'danger'}
  class:danger-ghost={kind === 'danger-ghost'}
  class:ghost={kind === 'ghost'}
  class:outline={kind === 'outline'}
  title={title ?? (iconOnly ? label : undefined)}
  {disabled}
  aria-disabled={ariaDisabled}
  aria-label={iconOnly ? label : undefined}
  aria-pressed={pressed}
  aria-haspopup={popup}
  aria-expanded={expanded}
  popovertarget={popoverTarget}
  onclick={(event) => { if (!disabled && !ariaDisabled) onclick?.(event) }}
>
  {#if children !== undefined}{@render children()}{:else}{label}{/if}
</button>

<style>
  button {
    --button-size: 2.5rem;
    --button-padding: 1rem;
    --button-font-size: 0.875rem;
    --button-colour: var(--caelestis-raised-surface);
    --button-foreground: var(--caelestis-text);
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    gap: 0.375rem;
    inline-size: unset;
    block-size: var(--button-size);
    min-block-size: 0;
    padding-inline: var(--button-padding);
    border: var(--caelestis-border-width) solid color-mix(in oklab, var(--button-colour), #000 calc(var(--caelestis-depth) * 5%));
    border-radius: var(--caelestis-radius);
    outline-color: var(--button-colour);
    background: var(--button-colour);
    color: var(--button-foreground);
    box-shadow:
      0 0.5px 0 0.5px oklch(100% 0 0 / calc(var(--caelestis-depth) * 6%)) inset,
      0 3px 2px -2px color-mix(in oklab, var(--button-colour) calc(var(--caelestis-depth) * 30%), transparent),
      0 4px 3px -2px color-mix(in oklab, var(--button-colour) calc(var(--caelestis-depth) * 30%), transparent);
    font: 600 var(--button-font-size)/1 var(--caelestis-font);
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
  }

  button.compact { --button-size: 1.5rem; --button-padding: 0.5rem; --button-font-size: 0.6875rem; }
  button.small { --button-size: 2rem; --button-padding: 0.75rem; --button-font-size: 0.75rem; }
  button.icon-only { inline-size: var(--button-size); padding-inline: 0; border-radius: var(--caelestis-pill-radius); }
  button.primary { --button-colour: var(--caelestis-primary); --button-foreground: var(--caelestis-primary-content); }
  button.success { --button-colour: var(--caelestis-success); --button-foreground: var(--caelestis-success-content); }
  button.warning { --button-colour: var(--caelestis-warning); --button-foreground: var(--caelestis-warning-content); }
  button.danger { --button-colour: var(--caelestis-danger); --button-foreground: var(--caelestis-danger-content); }
  button.ghost, button.danger-ghost { border-color: transparent; background: transparent; box-shadow: none; }
  button.danger-ghost { color: var(--caelestis-danger); }
  button.outline { border: max(1px, var(--caelestis-border-width)) solid color-mix(in oklab, currentColor 45%, transparent); background: transparent; box-shadow: none; }
  button.outline[aria-pressed='true'] { border-color: var(--caelestis-primary); background: color-mix(in oklab, var(--caelestis-primary) 14%, transparent); }
  button[aria-pressed='true'] { --button-colour: color-mix(in oklab, var(--caelestis-raised-surface) 95%, #000); box-shadow: none; }
  @media (hover: hover) {
    button:hover:not(:disabled, [aria-disabled='true']) { background: color-mix(in oklab, var(--button-colour), #000 7%); }
    button:is(.ghost, .danger-ghost, .outline):hover:not(:disabled, [aria-disabled='true']) { background: color-mix(in oklab, currentColor 10%, transparent); }
  }
  button:active:not(:disabled, [aria-disabled='true']) { translate: 0 0.5px; box-shadow: none; }
  button:is(:disabled, [aria-disabled='true']) { pointer-events: none; cursor: not-allowed; opacity: 0.3; }
  button:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }

  @media (prefers-reduced-motion: no-preference) {
    button { transition: color 200ms, background-color 200ms, border-color 200ms, box-shadow 200ms, transform 200ms; }
  }

  @media (forced-colors: active) {
    button { border-color: ButtonText; }
    button:is(.primary, .success, .warning, .danger) { background: Highlight; color: HighlightText; }
  }

  /* Pixel chrome: the .caelestis-bevel stack from PixelStyles does the drawing; these rules only
     steer its --bevel-* inputs and re-assert the stack over the classic backgrounds. */
  :host([data-caelestis-style='pixel']) button {
    --bevel-size: var(--button-size);
    border-radius: 0;
  }
  :host([data-caelestis-style='pixel']) button.primary {
    --bevel-color: var(--caelestis-primary);
    --bevel-light: var(--caelestis-pixel-primary-light);
    --bevel-dark: var(--caelestis-pixel-primary-shade);
    --button-foreground: var(--caelestis-primary-content);
    background: var(--bevel-stack);
  }
  :host([data-caelestis-style='pixel']) button:is(.success, .warning, .danger) {
    --bevel-light: color-mix(in srgb, var(--bevel-color) 65%, white);
    --bevel-dark: color-mix(in srgb, var(--bevel-color) 62%, black);
    background: var(--bevel-stack);
  }
  :host([data-caelestis-style='pixel']) button.success { --bevel-color: var(--caelestis-success); }
  :host([data-caelestis-style='pixel']) button.warning { --bevel-color: var(--caelestis-warning); }
  :host([data-caelestis-style='pixel']) button.danger { --bevel-color: var(--caelestis-danger); }
  :host([data-caelestis-style='pixel']) button:is(.ghost, .danger-ghost) {
    --bevel-fill: transparent;
    --bevel-frame: transparent;
    --bevel-top: transparent;
    --bevel-bottom: transparent;
    background: var(--bevel-stack);
  }
  /* The ink frame without the raised faces: flat, but framed like every other pixel control. */
  :host([data-caelestis-style='pixel']) button.outline {
    --bevel-fill: transparent;
    --bevel-top: transparent;
    --bevel-bottom: transparent;
    background: var(--bevel-stack);
  }
  @media (hover: hover) {
    :host([data-caelestis-style='pixel']) button:is(.ghost, .danger-ghost, .outline):hover:not(:disabled, [aria-disabled='true']) {
      --bevel-fill: color-mix(in oklab, currentColor 10%, transparent);
      background: var(--bevel-stack);
    }
  }
  :host([data-caelestis-style='pixel']) button:focus-visible {
    outline: 2px solid var(--caelestis-primary);
    outline-offset: 2px;
  }
</style>
