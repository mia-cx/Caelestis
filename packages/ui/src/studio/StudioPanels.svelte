<script lang="ts">
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { STUDIO_WINDOWS, type StudioWindowId, type TemplateStudioIntent, type TemplateStudioModel } from './model.js'
  import PanelContents from './PanelContents.svelte'
  import StudioStyles from './StudioStyles.svelte'
  import StudioWindow from './StudioWindow.svelte'

  /**
   * The studio's panels in place on a page, for a host that edits a draft without the studio's
   * bar: each group of panels is one window of tabs, stacked in the order given, as wide as the
   * host. The windows stay put and none closes, so a host shows only the panels it honours. The
   * map, the handles on it and every value stay the host's, as in `TemplateStudio`.
   */
  interface Props {
    model: TemplateStudioModel
    /** The windows, top to bottom, each the panels it holds as tabs. */
    groups: readonly (readonly StudioWindowId[])[]
    onIntent: (intent: TemplateStudioIntent) => void
    /** Whether the windows start folded to their tabs, for a host short on room. */
    folded?: boolean
  }
  let { model, groups, onIntent, folded: startFolded = false }: Props = $props()

  /** The panel in front and whether it is folded, per window, keyed by its first panel. */
  let fronts = $state<Partial<Record<StudioWindowId, StudioWindowId>>>({})
  let folded = $state<Partial<Record<StudioWindowId, boolean>>>({})
  const titleOf = (id: StudioWindowId): string => STUDIO_WINDOWS.find((window) => window.id === id)?.title ?? id
</script>

<div class="studio">
  {#each groups.filter((group) => group.length > 0) as group (group.join(' '))}
    {@const key = group[0] ?? 'dimensions'}
    {@const front = fronts[key] !== undefined && group.includes(fronts[key]) ? fronts[key] : key}
    <div class="frame caelestis-panel-surface">
      <StudioWindow
        tabs={group.map((id) => ({ id, title: titleOf(id) }))}
        active={front}
        collapsed={folded[key] ?? startFolded}
        onSelect={(id) => {
          // A tab picked on a folded window opens it on that panel.
          fronts[key] = id
          folded[key] = false
        }}
        onCollapse={(collapsed) => (folded[key] = collapsed)}
      >
        <PanelContents id={front} {model} {onIntent} />
      </StudioWindow>
    </div>
  {/each}
</div>

<MenuStyles />
<StudioStyles />

<style>
  .studio {
    --studio-window-width: 100%;
    display: flex;
    flex-direction: column;
    gap: 12px;
    font: 0.875rem/1.4 var(--caelestis-font);
    color: var(--caelestis-text);
  }
  .frame {
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius);
    background: var(--caelestis-surface);
    color: var(--caelestis-text);
    box-shadow: var(--caelestis-popover-shadow);
  }
</style>
