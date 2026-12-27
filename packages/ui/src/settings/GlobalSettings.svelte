<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import SectionHeader from '../foundations/SectionHeader.svelte'
  import SettingRow from '../foundations/SettingRow.svelte'
  import Toggle from '../foundations/Toggle.svelte'
  import { SIMULATED_INPUT, SIMULATED_INPUT_IDS, shortcutLabel, simulatedInputOn } from '@caelestis/shared'
  import type { GlobalSettingsIntent, GlobalSettingsModel, SettingsBooleanKey } from './model.js'

  /**
   * One section of the settings that apply to every Wplace tab. The panel's Settings view places
   * each between its own sections; the extension's popup shows them in a row.
   */
  let {
    section,
    model,
    onIntent,
    heading = true,
  }: {
    section: 'notifications' | 'contribution' | 'painters' | 'other-painters' | 'map' | 'privacy' | 'wplace-performance' | 'diagnostics' | 'accessibility' | 'dangerous'
    model: GlobalSettingsModel
    onIntent?: ((intent: GlobalSettingsIntent) => void) | undefined
    /** False on a settings page of its own, whose title already names the section. */
    heading?: boolean
  } = $props()

  const set = (key: SettingsBooleanKey, value: boolean): void => onIntent?.({ type: 'set-boolean', key, value })
</script>

{#snippet presence(showHint: string)}
  <SettingRow label={m.settings_show_presence()} hint={showHint}>{#snippet children()}<Toggle label={m.settings_show_presence()} checked={model.showPresence} onChange={(value) => set('showPresence', value)} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_show_viewports()} hint={m.settings_show_viewports_hint()}>{#snippet children()}<Toggle label={m.settings_show_viewports()} checked={model.showPresenceViewports} disabled={!model.showPresence} onChange={(value) => set('showPresenceViewports', value)} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_fill_viewports()} hint={m.settings_fill_viewports_hint()}>{#snippet children()}<Toggle label={m.settings_fill_viewports()} checked={model.fillPresenceViewports} disabled={!model.showPresence || !model.showPresenceViewports} onChange={(value) => set('fillPresenceViewports', value)} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_show_claims()} hint={m.settings_show_claims_hint()}>{#snippet children()}<Toggle label={m.settings_show_claims()} checked={model.showPresenceClaims} disabled={!model.showPresence} onChange={(value) => set('showPresenceClaims', value)} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_claims_while_painting()} hint={m.settings_claims_while_painting_hint()}>{#snippet children()}<Toggle label={m.settings_claims_while_painting()} checked={model.showPresenceClaimsOnlyWhilePainting} disabled={!model.showPresence || !model.showPresenceClaims} onChange={(value) => set('showPresenceClaimsOnlyWhilePainting', value)} />{/snippet}</SettingRow>
{/snippet}

{#snippet sharePresence()}
  <SettingRow label={m.settings_share_presence()} hint={m.settings_share_presence_hint()}>{#snippet children()}<Toggle label={m.settings_share_presence()} checked={model.sharePresence} onChange={(value) => set('sharePresence', value)} />{/snippet}</SettingRow>
{/snippet}

{#snippet contribution()}
  <SettingRow label={m.settings_report_paints()} hint={m.settings_report_paints_hint()}>{#snippet children()}<Toggle label={m.settings_report_paints()} checked={model.reportPaints} onChange={(value) => set('reportPaints', value)} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_share_tiles()} hint={m.settings_share_tiles_hint()}>{#snippet children()}<Toggle label={m.settings_share_tiles()} checked={model.shareTiles} onChange={(value) => set('shareTiles', value)} />{/snippet}</SettingRow>
{/snippet}

{#if section === 'notifications'}
  {#if heading}<SectionHeader title={m.settings_notifications()} icon="bell" />{/if}
  <p class="subtle">{m.settings_notifications_note()}</p>
  <SettingRow label={m.settings_regressions()} hint={m.settings_regressions_hint()}>{#snippet children()}<Toggle label={m.settings_regressions()} checked={model.notifyRegressions} onChange={(value) => set('notifyRegressions', value)} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_griefing()} hint={m.settings_griefing_hint()}>{#snippet children()}<Toggle label={m.settings_griefing()} checked={model.notifyGriefing} onChange={(value) => set('notifyGriefing', value)} />{/snippet}</SettingRow>
  {#if model.notifyUpdates !== undefined}
    <SettingRow label={m.settings_updates()} hint={m.settings_updates_hint()}>{#snippet children()}<Toggle label={m.settings_updates()} checked={model.notifyUpdates ?? true} onChange={(value) => set('notifyUpdates', value)} />{/snippet}</SettingRow>
  {/if}
  <SettingRow label={m.settings_activity()} hint={m.settings_activity_hint()}>{#snippet children()}<Toggle label={m.settings_activity()} checked={model.notifyActivity} onChange={(value) => set('notifyActivity', value)} />{/snippet}</SettingRow>
{:else if section === 'contribution'}
  {#if heading}<SectionHeader title={m.settings_contribution()} icon="share" />{/if}
  {@render contribution()}
{:else if section === 'painters'}
  {#if heading}<SectionHeader title={m.settings_painters()} icon="presence" />{/if}
  {@render sharePresence()}
  {@render presence(m.settings_show_presence_hint_rail())}
{:else if section === 'other-painters'}
  {@render presence(m.settings_show_presence_hint())}
{:else if section === 'map'}
  {#if heading}<SectionHeader title={m.settings_map()} icon="tileBorders" />{/if}
  <SettingRow label={m.settings_tile_borders()} hint={m.settings_tile_borders_hint()}>{#snippet children()}<Toggle label={m.settings_tile_borders()} checked={model.showTileBorders} onChange={(value) => set('showTileBorders', value)} />{/snippet}</SettingRow>
{:else if section === 'privacy'}
  {@render sharePresence()}
  {@render contribution()}
{:else if section === 'wplace-performance'}
  {#if (model.wplacePatches ?? []).length > 0}
    {#if heading}<SectionHeader title={m.settings_wplace_performance()} icon="speed" />{/if}
    <p class="subtle">{m.settings_wplace_performance_note()}</p>
    {#each model.wplacePatches ?? [] as patch (patch.id)}
      <SettingRow label={patch.label} hint={patch.hint}>{#snippet children()}<Toggle label={patch.label} checked={patch.enabled} onChange={(value) => onIntent?.({ type: 'set-wplace-patch', id: patch.id, enabled: value })} />{/snippet}</SettingRow>
    {/each}
  {/if}
{:else if section === 'diagnostics'}
  {#if heading}<SectionHeader title={m.settings_diagnostics()} icon="bug" />{/if}
  <SettingRow label={m.settings_debug_logging()} hint={m.settings_debug_logging_hint()}>{#snippet children()}<Toggle label={m.settings_debug_logging()} checked={model.debugLogging} onChange={(value) => set('debugLogging', value)} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_profiling()} hint={m.settings_profiling_hint()}>{#snippet children()}<Toggle label={m.settings_profiling()} checked={model.performanceProfiling} onChange={(value) => set('performanceProfiling', value)} />{/snippet}</SettingRow>
{:else if section === 'accessibility' && model.accessibility !== undefined}
  {@const accessibility = model.accessibility}
  {#if heading}<SectionHeader title={m.settings_accessibility()} icon="eye" />{/if}
  <SettingRow label={m.settings_falsetype()}>{#snippet children()}<Toggle label={m.settings_falsetype()} checked={accessibility.falseType} onChange={(value) => onIntent?.({ type: 'set-accessibility', key: 'falseType', value })} />{/snippet}</SettingRow>
  <SettingRow label={m.settings_cursors()}>{#snippet children()}<Toggle label={m.settings_cursors()} checked={accessibility.cursors} onChange={(value) => onIntent?.({ type: 'set-accessibility', key: 'cursors', value })} />{/snippet}</SettingRow>
{:else if section === 'dangerous'}
  {#if heading}<SectionHeader title={m.settings_dangerous()} icon="warning" />{/if}
  <p class="subtle">{m.settings_dangerous_note()}</p>
  <p class="subtle">{m.settings_dangerous_alliance_note()}</p>
  {#each SIMULATED_INPUT_IDS as id (id)}
    {@const feature = SIMULATED_INPUT[id]}
    <SettingRow label={feature.label}>
      {#snippet hint()}{#each feature.hint as part}{#if typeof part === 'string'}{part}{:else if 'fixed' in part}<kbd class="hint-key">{part.fixed}</kbd>{:else}<kbd class="hint-key">{shortcutLabel(model.shortcuts.bindings[part.key], model.shortcuts.platform) || m.settings_key_not_set()}</kbd>{/if}{/each}{/snippet}
      {#snippet details()}<small class="flags">{#if feature.flags.length > 0}{m.settings_trips()} {#each feature.flags as flag}<code>{flag}</code>{/each}{:else}{m.settings_untrusted_unflagged()}{/if}</small>{/snippet}
      {#snippet children()}
        <Toggle
          label={feature.label}
          checked={simulatedInputOn(model.simulatedInput, id)}
          onChange={(value) => onIntent?.({ type: 'set-simulated-input', id, value })}
        />
      {/snippet}
    </SettingRow>
  {/each}
{/if}

<style>
  .subtle { margin: 0.3rem var(--caelestis-content-inset, 1rem); color: var(--caelestis-muted-text); font-size: 0.72rem; }
  .flags { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.15rem 0.25rem; margin-block-start: 0.25rem; color: var(--caelestis-muted-text); font-size: 0.72rem; }
  .hint-key, .flags code { padding: 0.05rem 0.3rem; border: 1px solid var(--caelestis-border); border-radius: 0.3rem; background: var(--caelestis-raised-surface); color: var(--caelestis-text); font: 0.7rem/1.3 var(--caelestis-mono-font, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace); }
</style>
