<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { shift, tokenized } from '../foundations/motion.js'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import Toggle from '../foundations/Toggle.svelte'
  import {
    CLAIM_TOOL_GROUPS,
    type ClaimModeIntent,
    type ClaimModeModel,
    type ClaimOption,
    type ClaimToolEntry,
    type ClaimToolGroup,
    type ClaimToolGroupId,
    claimModeHint,
    claimOptionRange,
    claimToolEntry,
  } from './model.js'

  let { model, onIntent }: { model: ClaimModeModel; onIntent: (intent: ClaimModeIntent) => void } =
    $props()

  /** How long a press on a group button lasts before its flyout opens, like Illustrator. */
  const LONG_PRESS_MS = 400

  const capture = $derived(model.purpose !== 'claim')
  const wall = $derived(model.purpose === 'wall')
  const hint = $derived(model.message || claimModeHint(model.purpose, model.items, model.tool))
  const current = $derived(claimToolEntry(model.tool))
  const corners = $derived(current.options.find((option) => option === 'sides' || option === 'points'))
  const deleteLabel = $derived(
    model.selectedCount > 1 ? m.claim_delete_shapes({ count: model.selectedCount }) : m.claim_delete_shape(),
  )
  const range = (option: ClaimOption) => claimOptionRange(option, model.tool)
  const setOption = (option: ClaimOption, event: Event & { currentTarget: HTMLInputElement }) =>
    onIntent({ type: 'set-option', option, value: Number(event.currentTarget.value) })

  const shownIn = (group: ClaimToolGroup): ClaimToolEntry => claimToolEntry(model.shown[group.id])
  const title = (entry: ClaimToolEntry): string =>
    entry.key === '' ? entry.label : m.claim_tool_with_key({ tool: entry.label, key: entry.key })

  /** The group whose flyout is open, if any. */
  let open = $state<ClaimToolGroupId | null>(null)
  let pressTimer: ReturnType<typeof setTimeout> | null = null
  /** Set once a long press opened the flyout, so the release is not also a click. */
  let pressOpened = false

  const cancelPress = (): void => {
    if (pressTimer !== null) clearTimeout(pressTimer)
    pressTimer = null
  }
  const beginPress = (group: ClaimToolGroup, event: PointerEvent): void => {
    if (event.button !== 0 || group.tools.length < 2) return
    pressOpened = false
    cancelPress()
    pressTimer = setTimeout(() => {
      pressTimer = null
      pressOpened = true
      open = group.id
    }, LONG_PRESS_MS)
  }
  const endPress = (): void => cancelPress()
  const clickGroup = (group: ClaimToolGroup): void => {
    if (pressOpened) {
      pressOpened = false
      return
    }
    open = null
    onIntent({ type: 'set-tool', tool: model.shown[group.id] })
  }
  const openFlyout = (group: ClaimToolGroup, event: Event): void => {
    event.preventDefault()
    if (group.tools.length < 2) return
    open = open === group.id ? null : group.id
  }
  const pick = (entry: ClaimToolEntry): void => {
    open = null
    onIntent({ type: 'set-tool', tool: entry.tool })
  }
  /** Escape closes an open flyout, whoever has focus; nothing else sees that press. */
  const onWindowKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && open !== null) {
      event.preventDefault()
      event.stopImmediatePropagation()
      open = null
    }
  }

  /** Flyout menus pop out of the group's left-top corner: scale + fade + a blur that lifts. */
  const flyoutIn = tokenized(shift, '--caelestis-duration-fast')
  const flyoutOut = tokenized(shift, '--caelestis-duration-quick')
  /** Status text swaps in place: the old line exits upward while the new one arrives from below. */
  const hintSwap = tokenized(shift, '--caelestis-duration-quick')
</script>

<svelte:window onkeydowncapture={onWindowKeydown} />

<div class="mode" aria-label={wall ? m.claim_mode_wall() : capture ? m.claim_mode_capture() : m.claim_mode_claim()}>
  <nav class="drawer caelestis-surface" aria-label={wall ? m.claim_tools_wall() : capture ? m.claim_group_selection() : m.claim_tools_claim()}>
    {#each CLAIM_TOOL_GROUPS as group (group.id)}
      {@const entry = shownIn(group)}
      <div class="slot">
        <button
          type="button"
          class="tool"
          class:active={model.tool === entry.tool || group.tools.some((held) => held.tool === model.tool)}
          class:stacked={group.tools.length > 1}
          title={group.tools.length > 1 ? m.claim_tool_more({ tool: title(entry) }) : title(entry)}
          aria-label={entry.label}
          aria-pressed={group.tools.some((held) => held.tool === model.tool)}
          aria-haspopup={group.tools.length > 1 ? 'menu' : undefined}
          aria-expanded={group.tools.length > 1 ? open === group.id : undefined}
          data-group={group.id}
          disabled={model.pending}
          onpointerdown={(event) => beginPress(group, event)}
          onpointerup={endPress}
          onpointerleave={endPress}
          onpointercancel={endPress}
          onclick={() => clickGroup(group)}
          oncontextmenu={(event) => openFlyout(group, event)}
        >
          <Icon name={entry.icon} size="1.25rem" />
          {#if group.tools.length > 1}<span class="corner" aria-hidden="true"></span>{/if}
        </button>
        {#if open === group.id}
          <div class="flyout caelestis-surface" role="menu" aria-label={group.label} in:flyoutIn|global={{ scale: '--caelestis-scale-large', blur: '--caelestis-blur-small' }} out:flyoutOut|global={{ scale: '--caelestis-scale-large', blur: '--caelestis-blur-small' }}>
            {#each group.tools as held (held.tool)}
              <button
                type="button"
                role="menuitemradio"
                class="choice"
                class:active={model.tool === held.tool}
                aria-checked={model.tool === held.tool}
                data-tool={held.tool}
                onclick={() => pick(held)}
              >
                <Icon name={held.icon} size="1.1rem" />
                <span class="choice-label">{held.label}</span>
                {#if held.key !== ''}<kbd>{held.key}</kbd>{/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/each}
  </nav>

  <div class="bar caelestis-surface" role="toolbar" aria-label={wall ? m.claim_bar_wall() : capture ? m.claim_bar_capture() : m.claim_bar_claims()}>
    <div class="row">
      <div class="group tool-group" aria-label={m.claim_tool()}>
        <span class="tool-name"><Icon name={current.icon} size="1rem" />{current.label}</span>
        <div class="options">
          {#if corners !== undefined}
            <label class="option">
              <span>{corners === 'sides' ? m.claim_option_corners() : m.claim_option_points()}</span>
              <input
                class="caelestis-field"
                type="number"
                min={range(corners).min}
                max={range(corners).max}
                value={model.options[corners]}
                disabled={model.pending}
                onchange={(event) => setOption(corners, event)}
              />
            </label>
          {/if}
          {#if current.options.includes('inner')}
            <label class="option">
              <span>{m.claim_option_inner()}</span>
              <input class="caelestis-field" type="number" min={range('inner').min} max={range('inner').max} value={model.options.inner} disabled={model.pending} onchange={(event) => setOption('inner', event)} />
            </label>
          {/if}
          {#if current.options.includes('width')}
            <label class="option">
              <span>{m.claim_option_width()}</span>
              <input class="caelestis-field" type="number" min={range('width').min} max={range('width').max} value={model.options.width} disabled={model.pending} onchange={(event) => setOption('width', event)} />
            </label>
          {/if}
        </div>
        {#if current.subtracts}
          <label class="option">
            <Toggle label={m.claim_subtract()} compact checked={model.subtract} disabled={model.pending} onChange={(subtract) => onIntent({ type: 'set-subtract', subtract })} />
            <span>{m.claim_subtract()}</span>
          </label>
        {/if}
      </div>

      <div class="group status" aria-label={wall ? m.claim_bar_wall() : capture ? m.claim_status_selection() : m.claim_bar_claims()}>
        <span class="count">{m.claim_shapes({ count: model.items })}</span>
        <span class="dot" aria-hidden="true"></span>
        <span class="count">{model.pixels.toLocaleString()} px</span>
        <span class="delete" class:hidden={!model.selected}>
          <Button label={deleteLabel} size="compact" kind="ghost" disabled={model.pending || !model.selected} onclick={() => onIntent({ type: 'delete-item' })} />
        </span>
      </div>

      <div class="group actions">
        {#if wall}
          {#if model.items > 0}<Button label={m.capture_remove_wall()} size="compact" kind="danger-ghost" disabled={model.pending} onclick={() => onIntent({ type: 'remove-wall' })} />{/if}
          <Button label={m.common_cancel()} size="compact" kind="ghost" disabled={model.pending} onclick={() => onIntent({ type: 'cancel' })} />
          <Button label={m.claim_use_wall()} size="compact" kind="primary" disabled={model.pending || model.pixels === 0} onclick={() => onIntent({ type: 'capture', action: 'wall' })} />
        {:else if model.purpose === 'update'}
          <Button label={m.common_cancel()} size="compact" kind="ghost" disabled={model.pending} onclick={() => onIntent({ type: 'cancel' })} />
          <Button label={m.claim_update_template()} size="compact" kind="primary" disabled={model.pending || model.pixels === 0} onclick={() => onIntent({ type: 'capture', action: 'update' })} />
        {:else if model.purpose === 'snapshot'}
          <Button label={m.common_cancel()} size="compact" kind="ghost" disabled={model.pending} onclick={() => onIntent({ type: 'cancel' })} />
          <Button label={m.claim_export_png()} size="compact" kind="primary" disabled={model.pending || model.pixels === 0} onclick={() => onIntent({ type: 'capture', action: 'download' })} />
        {:else if capture}
          <Button label={m.common_cancel()} size="compact" kind="ghost" disabled={model.pending} onclick={() => onIntent({ type: 'cancel' })} />
          <Button label={m.claim_download_png()} size="compact" disabled={model.pending || model.pixels === 0} onclick={() => onIntent({ type: 'capture', action: 'download' })} />
          <Button label={m.claim_add_as_template()} size="compact" kind="primary" disabled={model.pending || model.pixels === 0} onclick={() => onIntent({ type: 'capture', action: 'template' })} />
        {:else}
          <span class="unsaved" class:visible={model.dirty} aria-live="polite">{model.dirty ? m.claim_unsaved() : ''}</span>
          <Button label={m.common_cancel()} size="compact" kind="ghost" disabled={model.pending} onclick={() => onIntent({ type: 'cancel' })} />
          <Button label={m.claim_save()} size="compact" kind="primary" disabled={model.pending || !model.dirty} onclick={() => onIntent({ type: 'confirm' })} />
        {/if}
      </div>
    </div>
    <p class="hint" class:message={model.message !== undefined} role="status" title={hint}>{#each [hint] as text (text)}<span class="hint-text" in:hintSwap|global={{ distance: '--caelestis-distance-micro', dy: 1, blur: '--caelestis-blur-small' }} out:hintSwap|global={{ distance: '--caelestis-distance-micro', dy: -1, blur: '--caelestis-blur-small' }}>{text}</span>{/each}</p>
  </div>
</div>

<style>
  .mode {
    --mode-open-dur: var(--caelestis-duration-medium);
    --mode-close-dur: var(--caelestis-duration-fast);
    --mode-ease: var(--caelestis-ease-smooth-out);
    position: fixed;
    inset: 0;
    pointer-events: none;
    font: 0.8125rem/1.4 var(--caelestis-font, ui-sans-serif, system-ui, sans-serif);
    color: var(--caelestis-text, #222);
  }
  /*
   * Enter/exit: the userscript drives the custom-element host through data-state. Movement rides
   * the `translate` property so `transform` stays free for centring. The drawer comes from off the
   * left edge; the bar drops from above. Closing surfaces stop taking input immediately.
   */
  .drawer {
    --rest-translate: 0 -50%;
    --hidden-translate: calc(-100% - 12px) -50%;
    position: absolute;
    inset-inline-start: 12px;
    inset-block-start: 50%;
    translate: var(--hidden-translate);
    opacity: 0;
    transition:
      translate var(--mode-open-dur) var(--mode-ease),
      opacity   var(--mode-open-dur) var(--mode-ease);
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 4px;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-box-radius, var(--caelestis-radius, 1rem));
    background: var(--caelestis-surface, white);
    box-shadow: var(--caelestis-popover-shadow, 0 10px 24px -6px rgb(0 0 0 / 0.28));
    pointer-events: auto;
  }
  :host([data-state='open']) .drawer { translate: var(--rest-translate); opacity: 1; }
  :host([data-state='closing']) .drawer {
    translate: var(--hidden-translate);
    opacity: 0;
    pointer-events: none;
    transition-duration: var(--mode-close-dur);
  }
  .slot {
    position: relative;
  }
  .tool {
    position: relative;
    display: grid;
    place-items: center;
    inline-size: 2.25rem;
    block-size: 2.25rem;
    border: 0;
    border-radius: calc(var(--caelestis-radius, 0.7rem) - 2px);
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  /* The active-tool highlight cross-fades rather than snapping between buttons. */
  .tool, .choice {
    transition:
      background-color var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out),
      color var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out);
  }
  .tool:hover:not(:disabled, .active) {
    background: color-mix(in oklab, currentColor 10%, transparent);
  }
  .tool.active {
    background: var(--caelestis-primary, oklch(0.68 0.15 244));
    color: white;
  }
  /* The active tool stays on its colour under the pointer; a tint of white on a white icon
     would make it vanish. */
  .tool.active:hover:not(:disabled) {
    background: color-mix(in oklab, var(--caelestis-primary, oklch(0.68 0.15 244)) 88%, black);
  }
  .tool:focus-visible {
    outline: 2px solid var(--caelestis-focus, currentColor);
    outline-offset: -2px;
  }
  /* Illustrator's little triangle: this button hides more tools behind a hold or right-click. */
  .corner {
    position: absolute;
    inset-inline-end: 3px;
    inset-block-end: 3px;
    inline-size: 0;
    block-size: 0;
    border-inline-start: 4px solid transparent;
    border-block-end: 4px solid currentColor;
    opacity: 0.7;
  }
  .flyout {
    position: absolute;
    inset-inline-start: calc(100% + 6px);
    inset-block-start: 0;
    transform-origin: top left;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-inline-size: 11rem;
    padding: 4px;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius, 0.7rem);
    background: var(--caelestis-surface, white);
    box-shadow: var(--caelestis-popover-shadow, 0 10px 24px -6px rgb(0 0 0 / 0.28));
    z-index: 1;
  }
  .choice {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.35rem 0.5rem;
    border: 0;
    border-radius: calc(var(--caelestis-radius, 0.7rem) - 2px);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .choice:hover:not(.active) {
    background: color-mix(in oklab, currentColor 10%, transparent);
  }
  .choice.active {
    background: var(--caelestis-primary, oklch(0.68 0.15 244));
    color: white;
  }
  .choice.active:hover {
    background: color-mix(in oklab, var(--caelestis-primary, oklch(0.68 0.15 244)) 88%, black);
  }
  .choice-label {
    flex: 1;
  }
  .choice kbd {
    font: 0.7rem/1 var(--caelestis-mono-font, ui-monospace, monospace);
    opacity: 0.7;
  }
  .bar {
    /* Centred with auto margins rather than a 50% offset: an absolutely positioned box offset
       to the middle only gets half the viewport as available width, which would cap fit-content
       at half the screen and clip the row. */
    translate: 0 calc(-100% - 12px);
    opacity: 0;
    transition:
      translate var(--mode-open-dur) var(--mode-ease),
      opacity   var(--mode-open-dur) var(--mode-ease);
    position: absolute;
    inset-block-start: 12px;
    inset-inline: 8rem;
    margin-inline: auto;
    box-sizing: border-box;
    inline-size: fit-content;
    max-inline-size: calc(100vw - 16rem);
    padding: 0.5rem 0.75rem 0.45rem;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-box-radius, var(--caelestis-radius, 1rem));
    background: var(--caelestis-surface, white);
    box-shadow: var(--caelestis-popover-shadow, 0 10px 24px -6px rgb(0 0 0 / 0.28));
    pointer-events: auto;
  }
  :host([data-state='open']) .bar { translate: 0 0; opacity: 1; }
  :host([data-state='closing']) .bar {
    translate: 0 calc(-100% - 12px);
    opacity: 0;
    pointer-events: none;
    transition-duration: var(--mode-close-dur);
  }
  /* One row, three groups, one height: the tool and its options, the claims, the actions. */
  .row {
    display: grid;
    grid-template-columns: max-content auto auto;
    align-items: center;
    gap: 1rem;
    min-block-size: 2.25rem;
  }
  .group {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-inline-size: 0;
  }
  .tool-group {
    gap: 0.75rem;
  }
  .tool-name {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    flex: none;
    font-weight: 600;
    white-space: nowrap;
  }
  .options {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .option {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    color: var(--caelestis-muted-text);
    white-space: nowrap;
  }
  .option input {
    inline-size: 3.25rem;
    block-size: 1.75rem;
    padding: 0 0.4rem;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius, 0.5rem);
    background: var(--caelestis-raised-surface, #eee);
    color: var(--caelestis-text);
    font: inherit;
    font-variant-numeric: tabular-nums;
  }
  .status {
    gap: 0.4rem;
    padding-inline: 0.75rem;
    border-inline: 1px solid var(--caelestis-border);
    color: var(--caelestis-muted-text);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .count {
    min-inline-size: 4.5ch;
    text-align: end;
  }
  .dot {
    flex: none;
    inline-size: 4px;
    block-size: 4px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.5;
  }
  /* The delete control keeps its place whether or not anything is selected. */
  .delete {
    margin-inline-start: 0.25rem;
    transition:
      opacity var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out),
      filter var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out),
      scale var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out),
      visibility var(--caelestis-duration-quick);
  }
  .delete.hidden {
    visibility: hidden;
    opacity: 0;
    filter: blur(var(--caelestis-blur-small, 2px));
    scale: var(--caelestis-scale-tiny, 0.99);
  }
  .actions {
    gap: 0.35rem;
  }
  .unsaved {
    min-inline-size: 4rem;
    color: var(--caelestis-muted-text);
    font-size: 0.72rem;
    text-align: end;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    opacity: 0;
    filter: blur(var(--caelestis-blur-small, 2px));
    scale: var(--caelestis-scale-tiny, 0.99);
    transition:
      opacity var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out),
      filter var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out),
      scale var(--caelestis-duration-quick) var(--caelestis-ease-smooth-out, ease-out);
  }
  .unsaved.visible {
    opacity: 1;
    filter: none;
    scale: 1;
  }
  /* One line, always the same height; the full text is the title. Outgoing and incoming text
     share one grid cell while the swap runs. */
  .hint {
    display: grid;
    margin: 0.3rem 0 0;
    inline-size: 0;
    min-inline-size: 100%;
    block-size: 1.1rem;
    overflow: hidden;
    color: var(--caelestis-muted-text);
    font-size: 0.72rem;
    line-height: 1.1rem;
    white-space: nowrap;
  }
  .hint-text {
    grid-area: 1 / 1;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint.message {
    color: var(--caelestis-text);
    font-weight: 500;
  }
  /* Narrow screens: the groups stack, each on its own line, and the actions stay reachable at
     the end. The bar spans the width between Wplace's controls instead of sizing to content. */
  @media (max-width: 56rem) {
    .bar {
      inset-inline: 3.5rem 7rem;
      inline-size: auto;
      max-inline-size: none;
    }
    .options {
      flex-wrap: wrap;
      row-gap: 0.35rem;
    }
    .row {
      grid-template-columns: 1fr;
      gap: 0.35rem;
      min-block-size: 0;
    }
    .group {
      min-block-size: 2.25rem;
    }
    .tool-group {
      flex-wrap: wrap;
    }
    .status {
      padding-inline: 0;
      border-inline: 0;
    }
    .actions {
      flex-wrap: wrap;
      justify-content: flex-end;
    }
  }

  /* Phones need one editing area below the canvas, clear of Wplace's bottom controls.
     Keep the tools and their flyouts together instead of covering the drawing with a sidebar.
     Here the whole card is the surface: it rises from below the viewport as one unit while the
     children inside stay put. */
  @media (max-width: 40rem) {
    .mode {
      inset: auto max(8px, env(safe-area-inset-right)) calc(4.25rem + env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
      display: flex;
      flex-direction: column;
      border: 1px solid var(--caelestis-border);
      border-radius: var(--caelestis-radius, 0.7rem);
      background: var(--caelestis-surface, white);
      box-shadow: var(--caelestis-popover-shadow, 0 10px 24px -6px rgb(0 0 0 / 0.28));
      translate: 0 calc(100% + 4.25rem + env(safe-area-inset-bottom));
      opacity: 0;
      transition:
        translate var(--mode-open-dur) var(--mode-ease),
        opacity   var(--mode-open-dur) var(--mode-ease);
    }
    :host([data-state='open']) .mode { translate: 0 0; opacity: 1; }
    :host([data-state='closing']) .mode {
      translate: 0 calc(100% + 4.25rem + env(safe-area-inset-bottom));
      opacity: 0;
      transition-duration: var(--mode-close-dur);
    }
    .drawer {
      position: static;
      flex-direction: row;
      justify-content: space-around;
      border: 0;
      border-block-end: 1px solid var(--caelestis-border);
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }
    .drawer, .bar { translate: none; opacity: 1; transition: none; }
    :host([data-state='closing']) .drawer, :host([data-state='closing']) .bar {
      translate: none;
      opacity: 1;
      pointer-events: none;
    }
    .tool {
      inline-size: 2.75rem;
      block-size: 2.75rem;
    }
    .flyout {
      inset-block: auto calc(100% + 8px);
      inset-inline: 0 auto;
      max-block-size: max(2.75rem, calc(100dvh - 20rem));
      overflow-y: auto;
      transform-origin: bottom left;
    }
    .slot:nth-last-child(-n + 2) .flyout {
      inset-inline: auto 0;
      transform-origin: bottom right;
    }
    .choice {
      min-block-size: 2.75rem;
    }
    .choice kbd {
      display: none;
    }
    .bar {
      position: static;
      inline-size: 100%;
      margin: 0;
      padding: 0.25rem 0.5rem 0.5rem;
      border: 0;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }
    .row {
      gap: 0;
    }
    .tool-group {
      justify-content: space-between;
      column-gap: 0.5rem;
      row-gap: 0;
    }
    .option {
      min-block-size: 2.75rem;
    }
    .option input {
      block-size: 2.75rem;
      box-sizing: border-box;
    }
    .options {
      order: 1;
      flex-basis: 100%;
      gap: 0 0.5rem;
    }
    .status {
      min-block-size: 2.75rem;
    }
    .delete {
      margin-inline-start: auto;
    }
    .actions {
      display: flex;
      flex-wrap: nowrap;
      gap: 0.25rem;
    }
    .actions :global(button), .delete :global(button) {
      min-block-size: 2.75rem;
      block-size: auto;
      padding: 0.5rem;
      font-size: 0.75rem;
      line-height: 1.2;
    }
    .actions :global(button) {
      flex: 1 1 0;
      min-inline-size: 0;
    }
    .actions :global(button.ghost) {
      flex: 0 0 auto;
    }
    .unsaved {
      min-inline-size: 0;
    }
    .hint {
      display: none;
    }
    .hint.message {
      display: grid;
      block-size: auto;
      max-block-size: 3.3rem;
      overflow-y: auto;
      white-space: normal;
    }
  }

  @media (max-width: 40rem) and (max-height: 24rem) {
    .flyout {
      inset-block: 0 auto;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .drawer, .bar, .tool, .choice, .delete, .unsaved { transition: none !important; }
  }
</style>
