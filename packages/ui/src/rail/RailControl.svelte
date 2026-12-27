<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import Logo from '../brand/Logo.svelte'
  import Icon from '../foundations/Icon.svelte'
  import type { RailControlModel } from './model.js'

  let { model, plain = false, caption = '' }: {
    model: RailControlModel
    /**
     * The page draws the button on the host, as one of its own: this one draws only its icon and
     * badge, and the focus ring the host can't show.
     */
    plain?: boolean
    /** A name shown beside its icon, as on a menu's full-width buttons; empty for none. */
    caption?: string
  } = $props()
</script>

<button
  type="button"
  class:caelestis-bevel={!plain}
  class:plain
  class:captioned={caption !== ''}
  class:pressed={model.pressed && !plain}
  class:danger={model.danger}
  title={model.title ?? model.label}
  aria-label={model.label}
  aria-busy={model.busy}
  aria-pressed={model.pressed}
  aria-expanded={model.expanded}
  aria-controls={model.controls}
  aria-haspopup={model.popup}
  aria-disabled={model.disabled}
>
  {#if model.icon === 'logo'}<Logo />{:else}<Icon name={model.icon} size="1.25rem" />{/if}
  {#if caption !== ''}<span aria-hidden="true">{caption}</span>{/if}
  {#if model.group}<span class="group" aria-hidden="true"></span>{/if}
  {#if model.badge !== undefined && model.badge > 0}
    <span class="badge" aria-label={m.rail_new_alarms({ count: model.badge })}>{model.badge}</span>
  {/if}
</button>

<style>
  button {
    --button-base-colour: var(--caelestis-raised-surface);
    --button-colour: var(--button-base-colour);
    position: relative;
    display: grid;
    place-items: center;
    inline-size: var(--caelestis-touch-target);
    block-size: var(--caelestis-touch-target);
    padding: 0;
    border: var(--caelestis-border-width) solid color-mix(in oklab, var(--button-colour), #000 calc(var(--caelestis-depth) * 5%));
    border-radius: var(--caelestis-pill-radius);
    outline-color: var(--button-colour);
    background: var(--button-colour);
    color: var(--caelestis-text);
    box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1);
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
  }
  button.captioned { display: flex; justify-content: center; align-items: center; gap: 0.5rem; font: inherit; white-space: nowrap; }
  button.pressed { --button-base-colour: var(--caelestis-primary); color: var(--caelestis-primary-content); }
  button.danger { color: var(--caelestis-danger); }
  button[aria-disabled='true'] { cursor: not-allowed; opacity: 0.5; }
  @media (hover: hover) { button:hover:not([aria-disabled='true']) { --button-colour: color-mix(in oklab, var(--button-base-colour), #000 7%); } }
  button:active:not([aria-disabled='true']) { translate: 0 0.5px; box-shadow: none; }
  button:focus-visible { outline: 2px solid var(--button-colour, var(--caelestis-focus)); outline-offset: 2px; }
  .badge { position: absolute; inset-block-start: -0.35rem; inset-inline-end: -0.35rem; display: grid; place-items: center; min-inline-size: 1.2rem; block-size: 1.2rem; padding-inline: 0.25rem; border: 2px solid var(--button-colour); border-radius: var(--caelestis-pill-radius); background: var(--caelestis-danger); color: var(--caelestis-danger-content); font: 800 0.65rem/1 var(--caelestis-font); }
  .group { position: absolute; inset-block-end: 4px; inset-inline-end: 4px; border: 3px solid; border-block-start-color: transparent; border-inline-start-color: transparent; }
  @media (prefers-reduced-motion: no-preference) { button { transition: color 200ms, background-color 200ms, border-color 200ms, box-shadow 200ms, translate 200ms; } }

  /* Pixel chrome: square bevel flush with Wplace's own rail buttons. */
  :host([data-caelestis-style='pixel']) button {
    --bevel-size: var(--caelestis-touch-target);
    border-radius: 0;
    box-shadow: 3px 3px 0 var(--caelestis-pixel-shadow);
  }
  /* The rail's own pressed look is solid primary; it out-specifies the shared pressed rule. */
  :host([data-caelestis-style='pixel']) button.pressed[aria-pressed='true']:not([aria-disabled='true']) {
    --bevel-color: var(--caelestis-primary);
    --bevel-light: var(--caelestis-pixel-primary-light);
    --bevel-dark: var(--caelestis-pixel-primary-shade);
    color: var(--caelestis-primary-content);
    background: var(--bevel-stack);
  }
  :host([data-caelestis-style='pixel']) button.danger { color: var(--caelestis-danger); }
  :host([data-caelestis-style='pixel']) button:focus-visible {
    outline: 2px solid var(--caelestis-primary);
    outline-offset: 2px;
  }
  :host([data-caelestis-style='pixel']) .badge {
    border-color: var(--caelestis-pixel-ink);
    border-radius: 0;
  }
  /* Plain: the host is the button, so this one fills it and takes its colour, and Wplace's cursors
     when it has its own. A focused shadow button doesn't make its host match :focus-visible, so
     the ring is drawn here, past the host's border, in its outline colour, or primary as Wplace's
     pixel buttons draw it. */
  :host button.plain { inline-size: 100%; block-size: 100%; border: 0; border-radius: inherit; background: none; color: inherit; box-shadow: none; transition: none; cursor: var(--cursor-pointer, pointer); }
  :host button.plain[aria-disabled='true'] { cursor: var(--cursor-not-allowed, not-allowed); }
  :host button.plain:active { translate: none; }
  :host button.plain:focus-visible { outline: 2px solid; outline-color: inherit; outline-offset: calc(2px + var(--caelestis-border-width)); }
  :host([data-caelestis-style='pixel']) button.plain:focus-visible { outline-color: var(--caelestis-primary); }
  :host button.plain .badge { border-color: var(--caelestis-surface); }
  @media (forced-colors: active) {
    :host([data-caelestis-style='pixel']) button:not(.plain) { border: 2px solid ButtonText; }
    /* As specific as the pixel pressed rule above, so the system colours win over its bevel. */
    :host([data-caelestis-style='pixel']) button.pressed[aria-pressed='true']:not([aria-disabled='true']) { background: Highlight; color: HighlightText; }
  }
</style>
