<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />

<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import GlobalSettings from '../settings/GlobalSettings.svelte'
  import type { ExtensionSettingsModel } from '../settings/model.js'
  import { intentEmitter } from './registry.js'

  /** The extension's toolbar popup: the settings that apply to every Wplace tab. */
  let { model }: { model?: ExtensionSettingsModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-extension-settings')
</script>

<MenuStyles />

{#if model}
  <div class="settings">
    <p class="version">{m.extension_version({ version: model.version })}</p>
    {#each ['notifications', 'contribution', 'painters', 'map', 'wplace-performance', 'diagnostics', 'accessibility', 'dangerous'] as const as section}
      <GlobalSettings {section} {model} onIntent={emit} />
    {/each}
  </div>
{/if}

<PixelStyles />

<style>
  :host { display: block; }
  .settings { padding-block-end: 0.75rem; color: var(--caelestis-text); font: 400 0.875rem/1.35 var(--caelestis-font); }
  .version { margin: 0.6rem var(--caelestis-content-inset, 1rem) 0; color: var(--caelestis-muted-text); font-size: 0.72rem; }
</style>
