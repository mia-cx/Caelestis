<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import Icon from './Icon.svelte'

  /**
   * The reset at the end of a setting row, in the column every row's reset shares. It stays in
   * place, greyed out, while the value is already at its default. Without `onReset` it keeps the
   * column's space empty, for a row with nothing to reset.
   */
  let {
    label,
    atDefault = false,
    disabled = false,
    onReset,
  }: {
    label: string
    atDefault?: boolean
    disabled?: boolean
    onReset?: (() => void) | undefined
  } = $props()
</script>

{#if onReset === undefined}
  <span class="slot" aria-hidden="true"></span>
{:else}
  <button
    type="button"
    disabled={disabled || atDefault}
    aria-label={m.reset_setting({ setting: label.toLowerCase() })}
    title={m.reset_setting({ setting: label.toLowerCase() })}
    onclick={onReset}
  ><Icon name="reset" size="0.75rem" /></button>
{/if}

<style>
  button, .slot { display: grid; flex: 0 0 1.5rem; place-items: center; inline-size: 1.5rem; block-size: 1.5rem; }
  button { padding: 0; border: 0; border-radius: var(--caelestis-pill-radius); background: transparent; color: inherit; cursor: pointer; }
  button:disabled { opacity: 0.3; cursor: default; }
  button:hover:not(:disabled) { background: color-mix(in oklab, currentColor 10%, transparent); }
  button:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
</style>
