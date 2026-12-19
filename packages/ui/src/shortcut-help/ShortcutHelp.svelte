<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import {
    DANGEROUS_SETTINGS,
    keyBindingCodes,
    SHORTCUT_IDS,
    SHORTCUTS,
    type ShortcutBindings,
    type ShortcutCategory,
    type ShortcutId,
    type SimulatedInputSwitches,
    shortcutLabel,
    simulatedShortcutNote,
  } from '@caelestis/shared'
  import { onMount } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import type { ShortcutHelpIntent, ShortcutHelpModel, ShortcutHelpPlatform } from './model.js'

  interface ShortcutRow {
    readonly key: string
    readonly label: string
    readonly note?: string | undefined
  }

  interface ShortcutSet {
    readonly id: string
    readonly category: ShortcutCategory
    readonly title: string
    readonly description: string
    readonly rows: readonly ShortcutRow[]
    readonly keyboardKeys: readonly string[]
  }

  /**
   * A group of related actions explained together. Sentences are written per action so an action
   * without a key drops out of the explanation instead of reading as "No key selects…".
   */
  interface SetDefinition {
    readonly id: string
    readonly category: ShortcutCategory
    readonly title: string
    readonly shortcuts: readonly ShortcutId[]
    readonly sentence: (key: string, id: ShortcutId) => string
  }

  interface KeyboardKey {
    readonly code: string
    readonly legend: string
    readonly width?: number
  }

  let {
    model,
    onIntent,
  }: {
    model: ShortcutHelpModel
    onIntent?: (intent: ShortcutHelpIntent) => void
  } = $props()

  const emit = (intent: ShortcutHelpIntent): void => onIntent?.(intent)
  const sets = $derived(shortcutSetsFor(model.platform, model.bindings, model.simulatedInput))
  /** A modifier such as Shift can belong to several groups; the first listed one answers hover. */
  const setsByKeyboardKey = $derived.by(() => {
    const byKey = new Map<string, ShortcutSet[]>()
    for (const set of sets) {
      for (const key of set.keyboardKeys) byKey.set(key, [...(byKey.get(key) ?? []), set])
    }
    return byKey
  })
  const rows = $derived(keyboardRowsFor(model.platform))

  let dialog: HTMLDialogElement
  let closeControl: HTMLElement
  let map: HTMLElement
  let keyboard: HTMLElement
  let callout: HTMLElement
  let connectors: SVGSVGElement
  let activeSetId = $state<string | null>(null)
  const activeSet = $derived(sets.find((set) => set.id === activeSetId))
  let drawFrame = 0

  const NO_KEY = m.shortcuts_not_set()

  const drawConnectors = (): void => {
    drawFrame = 0
    connectors.replaceChildren()
    if (activeSetId === null || !map.isConnected) return
    const mapRect = map.getBoundingClientRect()
    const keyboardRect = keyboard.getBoundingClientRect()
    const calloutRect = callout.getBoundingClientRect()
    if (mapRect.width <= 0 || mapRect.height <= 0) return
    connectors.setAttribute('viewBox', `0 0 ${mapRect.width} ${mapRect.height}`)
    const stacked = calloutRect.top >= keyboardRect.bottom - 1
    const anchorX = stacked
      ? calloutRect.left + calloutRect.width / 2 - mapRect.left
      : calloutRect.left - mapRect.left
    const anchorY = stacked
      ? calloutRect.top - mapRect.top
      : calloutRect.top + calloutRect.height / 2 - mapRect.top
    for (const key of Array.from(map.querySelectorAll<HTMLElement>('[data-active]'))) {
      const rect = key.getBoundingClientRect()
      const startX = rect.left + rect.width / 2 - mapRect.left
      const startY = rect.top + rect.height / 2 - mapRect.top
      const bendX = stacked ? startX : startX + (anchorX - startX) * 0.58
      const bendY = stacked ? startY + (anchorY - startY) * 0.58 : startY
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', `M ${startX} ${startY} L ${bendX} ${bendY} L ${anchorX} ${anchorY}`)
      connectors.appendChild(path)
    }
  }

  const queueConnectors = (): void => {
    if (drawFrame !== 0) cancelAnimationFrame(drawFrame)
    drawFrame = requestAnimationFrame(drawConnectors)
  }

  const inspect = (set: ShortcutSet): void => {
    activeSetId = set.id
    queueConnectors()
  }

  const clear = (set: ShortcutSet, relatedTarget: EventTarget | null): void => {
    if (activeSetId !== set.id) return
    if (
      relatedTarget instanceof HTMLElement &&
      relatedTarget.dataset.shortcutSets?.split(' ').includes(set.id) === true
    ) return
    activeSetId = null
    connectors.replaceChildren()
  }

  onMount(() => {
    if (!dialog.open) dialog.showModal()
    closeControl.querySelector<HTMLButtonElement>('button')?.focus()
    window.addEventListener('resize', queueConnectors)
    return () => {
      if (drawFrame !== 0) cancelAnimationFrame(drawFrame)
      window.removeEventListener('resize', queueConnectors)
    }
  })

  const OPACITY_SHORTCUTS = SHORTCUT_IDS.filter((id) => SHORTCUTS[id].opacity !== undefined)
  const opacityPercent = (id: ShortcutId): string => `${Math.round((SHORTCUTS[id].opacity ?? 0) * 100)}%`

  function setDefinitions(simulatedInput: SimulatedInputSwitches): readonly SetDefinition[] {
    const switchedOff = (id: ShortcutId): boolean => simulatedShortcutNote(id, simulatedInput) !== undefined
    return [
      {
        id: 'colour-cycle', category: 'Painting', title: m.shortcut_help_cycle(),
        shortcuts: ['cycle-colour-previous', 'cycle-colour-next'],
        sentence: (key, id) => {
          const previous = id === 'cycle-colour-previous'
          if (switchedOff(id))
            return previous
              ? m.shortcut_help_cycle_previous_off({ key, where: DANGEROUS_SETTINGS })
              : m.shortcut_help_cycle_next_off({ key, where: DANGEROUS_SETTINGS })
          return previous ? m.shortcut_help_cycle_previous({ key }) : m.shortcut_help_cycle_next({ key })
        },
      },
      {
        id: 'paint', category: 'Painting', title: m.shortcut_help_paint(),
        shortcuts: ['paint-action', 'cancel-paint'],
        sentence: (key, id) =>
          id !== 'paint-action'
            ? m.shortcut_help_paint_cancel({ key })
            : switchedOff(id)
              ? m.shortcut_help_paint_off({ key, where: DANGEROUS_SETTINGS })
              : m.shortcut_help_paint_on({ key }),
      },
      {
        id: 'shade-swap', category: 'Painting', title: m.shortcut_help_shade_swap(),
        shortcuts: ['shade-swap'],
        sentence: (key, id) =>
          switchedOff(id)
            ? m.shortcut_help_shade_swap_off({ key, where: DANGEROUS_SETTINGS })
            : m.shortcut_help_shade_swap_on({ key }),
      },
      {
        id: 'fly', category: 'Painting', title: m.shortcut_help_fly(),
        shortcuts: ['fly-to-colour'],
        sentence: (key) => m.shortcut_help_fly_sentence({ key }),
      },
      {
        id: 'peek', category: 'Painting', title: m.shortcut_help_peek(),
        shortcuts: ['peek-overlays'],
        sentence: (key) => m.shortcut_help_peek_sentence({ key }),
      },
      {
        id: 'history', category: 'Painting', title: m.shortcut_help_history(),
        shortcuts: ['undo-paint', 'redo-paint'],
        sentence: (key, id) =>
          id === 'undo-paint' ? m.shortcut_help_history_undo({ key }) : m.shortcut_help_history_redo({ key }),
      },
      {
        id: 'panel', category: 'Overlay', title: m.shortcut_help_panel(),
        shortcuts: ['toggle-panel'],
        sentence: (key) => m.shortcut_help_panel_sentence({ key }),
      },
      {
        id: 'theme', category: 'Overlay', title: m.shortcut_help_theme(),
        shortcuts: ['toggle-theme'],
        sentence: (key) => m.shortcut_help_theme_sentence({ key }),
      },
      {
        id: 'claim', category: 'Overlay', title: m.shortcut_help_claim(),
        shortcuts: ['claim-mode'],
        sentence: (key) => m.shortcut_help_claim_sentence({ key }),
      },
      {
        id: 'presence', category: 'Overlay', title: m.shortcut_help_presence(),
        shortcuts: ['toggle-presence'],
        sentence: (key) => m.shortcut_help_presence_sentence({ key }),
      },
      {
        id: 'rings', category: 'Overlay', title: m.shortcut_help_rings(),
        shortcuts: ['toggle-rings'],
        sentence: (key) => m.shortcut_help_rings_sentence({ key }),
      },
      {
        id: 'selected-colour', category: 'Overlay', title: m.shortcut_help_selected_colour(),
        shortcuts: ['toggle-colour'],
        sentence: (key) => m.shortcut_help_selected_colour_sentence({ key }),
      },
      {
        id: 'template-menu', category: 'Overlay', title: m.shortcut_help_template_menu(),
        shortcuts: ['toggle-template-menu'],
        sentence: (key) => m.shortcut_help_template_menu_sentence({ key }),
      },
      {
        id: 'visibility', category: 'Overlay', title: m.shortcut_help_visibility(),
        shortcuts: ['toggle-visibility'],
        sentence: (key) => m.shortcut_help_visibility_sentence({ key }),
      },
      {
        id: 'mismatch-markers', category: 'Overlay', title: m.shortcut_help_mismatch_markers(),
        shortcuts: ['toggle-markers'],
        sentence: (key) => m.shortcut_help_mismatch_markers_sentence({ key }),
      },
      {
        id: 'selected-markers', category: 'Overlay', title: m.shortcut_help_selected_markers(),
        shortcuts: ['toggle-selected-colour-markers'],
        sentence: (key) => m.shortcut_help_selected_markers_sentence({ key }),
      },
      {
        id: 'opacity', category: 'Overlay', title: m.shortcut_help_opacity(),
        shortcuts: OPACITY_SHORTCUTS,
        sentence: (key, id) => m.shortcut_help_opacity_sentence({ key, opacity: opacityPercent(id) }),
      },
      {
        id: 'help', category: 'Overlay', title: m.shortcut_help_help(),
        shortcuts: ['show-shortcut-help'],
        sentence: (key) => m.shortcut_help_help_sentence({ key }),
      },
    ]
  }

  function shortcutSetsFor(
    platform: ShortcutHelpPlatform,
    bindings: ShortcutBindings,
    simulatedInput: SimulatedInputSwitches,
  ): readonly ShortcutSet[] {
    const labelOf = (id: ShortcutId): string => shortcutLabel(bindings[id], platform)
    const pencil: ShortcutSet = {
      id: 'pencil', category: 'Painting', title: m.shortcut_help_pencil(),
      description: m.shortcut_help_pencil_description(),
      rows: [{ key: 'E', label: m.shortcut_help_pencil_row() }], keyboardKeys: ['KeyE'],
    }
    const sets = setDefinitions(simulatedInput).map((definition): ShortcutSet => {
      const bound = definition.shortcuts.filter((id) => bindings[id].length > 0)
      const sentences = bound.map((id) => definition.sentence(labelOf(id), id))
      const digitRow = digitOpacityRow(definition, labelOf)
      const description = digitRow !== null
        ? m.shortcut_help_opacity_digits()
        : sentences.length === 0
          ? m.shortcut_help_no_key()
          : sentences.join(' ')
      const rows = digitRow ?? rowsFor(definition, labelOf, simulatedInput)
      const keyboardKeys = [...new Set(
        bound.flatMap((id) => bindings[id].flatMap((binding) => keyBindingCodes(binding, platform))),
      )]
      return { id: definition.id, category: definition.category, title: definition.title, description, rows, keyboardKeys }
    })
    // Wplace's own pencil key sits between the paint draft and colour-jump groups, as on the keyboard.
    const fly = sets.findIndex((set) => set.id === 'fly')
    return [...sets.slice(0, fly), pencil, ...sets.slice(fly)]
  }

  /** The five opacity steps collapse to one `1–5` row while they still sit on the digit keys. */
  function digitOpacityRow(definition: SetDefinition, labelOf: (id: ShortcutId) => string): readonly ShortcutRow[] | null {
    if (definition.id !== 'opacity') return null
    const labels = definition.shortcuts.map(labelOf)
    const consecutiveDigits = labels.every((label, index) => label === String(index + 1))
    return consecutiveDigits ? [{ key: '1–5', label: m.shortcut_help_overlay_opacity() }] : null
  }

  function rowsFor(
    definition: SetDefinition,
    labelOf: (id: ShortcutId) => string,
    simulatedInput: SimulatedInputSwitches,
  ): readonly ShortcutRow[] {
    return definition.shortcuts.map((id) => {
      const label = labelOf(id)
      return {
        key: label === '' ? NO_KEY : label,
        label: SHORTCUTS[id].label,
        note: simulatedShortcutNote(id, simulatedInput),
      }
    })
  }

  function keyboardRowsFor(platform: ShortcutHelpPlatform): readonly (readonly KeyboardKey[])[] {
    return [
      [
        { code: 'Escape', legend: 'Esc', width: 1.25 },
        { code: 'Backquote', legend: '`' }, { code: 'Digit1', legend: '1' },
        { code: 'Digit2', legend: '2' }, { code: 'Digit3', legend: '3' },
        { code: 'Digit4', legend: '4' }, { code: 'Digit5', legend: '5' },
        { code: 'Digit6', legend: '6' }, { code: 'Digit7', legend: '7' },
        { code: 'Digit8', legend: '8' }, { code: 'Digit9', legend: '9' },
        { code: 'Digit0', legend: '0' }, { code: 'Minus', legend: '-' },
        { code: 'Equal', legend: '=' }, { code: 'Backspace', legend: '⌫', width: 2 },
      ],
      [
        { code: 'Tab', legend: 'Tab', width: 1.5 }, { code: 'KeyQ', legend: 'Q' },
        { code: 'KeyW', legend: 'W' }, { code: 'KeyE', legend: 'E' },
        { code: 'KeyR', legend: 'R' }, { code: 'KeyT', legend: 'T' },
        { code: 'KeyY', legend: 'Y' }, { code: 'KeyU', legend: 'U' },
        { code: 'KeyI', legend: 'I' }, { code: 'KeyO', legend: 'O' },
        { code: 'KeyP', legend: 'P' }, { code: 'BracketLeft', legend: '[' },
        { code: 'BracketRight', legend: ']' }, { code: 'Backslash', legend: '\\', width: 1.5 },
      ],
      [
        { code: 'CapsLock', legend: 'Caps', width: 1.75 }, { code: 'KeyA', legend: 'A' },
        { code: 'KeyS', legend: 'S' }, { code: 'KeyD', legend: 'D' },
        { code: 'KeyF', legend: 'F' }, { code: 'KeyG', legend: 'G' },
        { code: 'KeyH', legend: 'H' }, { code: 'KeyJ', legend: 'J' },
        { code: 'KeyK', legend: 'K' }, { code: 'KeyL', legend: 'L' },
        { code: 'Semicolon', legend: ';' }, { code: 'Quote', legend: "'" },
        { code: 'Enter', legend: 'Enter', width: 2.25 },
      ],
      [
        { code: 'ShiftLeft', legend: 'Shift', width: 2.25 }, { code: 'KeyZ', legend: 'Z' },
        { code: 'KeyX', legend: 'X' }, { code: 'KeyC', legend: 'C' },
        { code: 'KeyV', legend: 'V' }, { code: 'KeyB', legend: 'B' },
        { code: 'KeyN', legend: 'N' }, { code: 'KeyM', legend: 'M' },
        { code: 'Comma', legend: ',' }, { code: 'Period', legend: '.' },
        { code: 'Slash', legend: '/' }, { code: 'ShiftRight', legend: 'Shift', width: 2.75 },
      ],
      platform === 'mac'
        ? [
            { code: 'ControlLeft', legend: 'Ctrl', width: 1.5 },
            { code: 'AltLeft', legend: 'Opt', width: 1.5 },
            { code: 'MetaLeft', legend: 'Cmd', width: 1.5 },
            { code: 'Space', legend: 'Space', width: 11.5 },
          ]
        : [
            { code: 'ControlLeft', legend: 'Ctrl', width: 1.5 },
            { code: 'MetaLeft', legend: 'Win', width: 1.5 },
            { code: 'AltLeft', legend: 'Alt', width: 1.5 },
            { code: 'Space', legend: 'Space', width: 11.5 },
          ],
    ]
  }
</script>

<dialog
  bind:this={dialog}
  data-caelestis-shortcut-help
  data-caelestis-top-layer
  aria-labelledby="caelestis-shortcut-help-title"
  onclose={() => emit({ type: 'close' })}
  onclick={(event) => { if (event.target === dialog) emit({ type: 'close' }) }}
>
  <div class="caelestis-shortcut-box caelestis-panel-surface">
    <header>
      <h2 id="caelestis-shortcut-help-title">{m.shortcut_help_title()}</h2>
      <span bind:this={closeControl}><Button label={m.common_close()} kind="ghost" size="small" onclick={() => emit({ type: 'close' })}>{m.common_close()}</Button></span>
    </header>

    <div class="content">
      <div class="caelestis-shortcut-layout">
        <div class="caelestis-shortcut-groups">
          {#each ['Painting', 'Overlay'] as category}
            <section>
              <h3 class="caelestis-shortcut-group-title">{category === 'Painting' ? m.shortcuts_category_painting() : m.shortcuts_category_overlay()}</h3>
              <dl class="caelestis-shortcut-list">
                {#each sets.filter((set) => set.category === category).flatMap((set) => set.rows) as row}
                  <dt><kbd class:caelestis-shortcut-unset={row.key === NO_KEY}>{row.key}</kbd></dt>
                  <dd>{row.label}{#if row.note !== undefined}<small class="caelestis-shortcut-row-note">{row.note}</small>{/if}</dd>
                {/each}
              </dl>
            </section>
          {/each}
        </div>

        <section
          bind:this={map}
          class="caelestis-keymap"
          data-platform={model.platform}
          data-active-set={activeSetId}
          aria-label={m.shortcut_help_keyboard()}
        >
          <div bind:this={keyboard} class="caelestis-keymap-keyboard">
            {#each rows as keys, rowIndex}
              <div class="caelestis-keymap-row" style:--caelestis-key-row={rowIndex}>
                {#each keys as definition (definition.code)}
                  {@const keySets = setsByKeyboardKey.get(definition.code)}
                  {@const set = keySets?.[0]}
                  {@const units = definition.width ?? 1}
                  {#if set === undefined || keySets === undefined}
                    <span
                      class="caelestis-keymap-key"
                      data-key-units={units}
                      data-keyboard-key={definition.code}
                      style:--caelestis-key-units={units}
                      aria-hidden="true"
                    >{definition.legend}</span>
                  {:else}
                    <button
                      type="button"
                      class="caelestis-keymap-key caelestis-keymap-key--bound"
                      data-active={keySets.some((candidate) => candidate.id === activeSetId) ? '' : undefined}
                      data-key-units={units}
                      data-keyboard-key={definition.code}
                      data-shortcut-set={set.id}
                      data-shortcut-sets={keySets.map((candidate) => candidate.id).join(' ')}
                      style:--caelestis-key-units={units}
                      aria-label={`${definition.legend}: ${set.title}`}
                      aria-describedby="caelestis-keymap-callout"
                      onpointerenter={() => inspect(set)}
                      onpointerleave={(event) => clear(set, event.relatedTarget)}
                      onfocus={() => inspect(set)}
                      onblur={(event) => clear(set, event.relatedTarget)}
                      onclick={() => inspect(set)}
                    >{definition.legend}</button>
                  {/if}
                {/each}
              </div>
            {/each}
          </div>

          <aside bind:this={callout} id="caelestis-keymap-callout" class="caelestis-keymap-callout" aria-live="polite">
            <p class="caelestis-keymap-callout-hint">{m.shortcut_help_callout_hint()}</p>
            <!-- Every description sits invisibly in the same cell, so the callout keeps the height of
                 the longest one and the keyboard never shifts out from under the pointer. -->
            {#each sets as set (set.id)}
              <div class="caelestis-keymap-callout-sizer" aria-hidden="true">
                <strong>{set.title}</strong>
                <p>{set.description}</p>
              </div>
            {/each}
            <div class="caelestis-keymap-callout-detail">
              {#if activeSet !== undefined}
                <strong>{activeSet.title}</strong>
                <p>{activeSet.description}</p>
              {/if}
            </div>
          </aside>
          <svg bind:this={connectors} class="caelestis-keymap-connectors" aria-hidden="true"></svg>
        </section>
      </div>
      <p class="caelestis-shortcut-note">{m.shortcut_help_note()}</p>
    </div>
  </div>
</dialog>

<style>
  :global(*) { box-sizing: border-box; }
  dialog {
    --modal-open-dur: var(--caelestis-duration-fast);
    --modal-close-dur: var(--caelestis-duration-quick);
    --modal-scale: var(--caelestis-scale-large);
    --modal-scale-close: var(--caelestis-scale-large);
    --modal-ease: var(--caelestis-ease-smooth-out);
    position: fixed; inset: 0; inline-size: 100%; max-inline-size: none; block-size: 100%; max-block-size: none; margin: 0; padding: 0; border: 0; background: transparent; color: var(--caelestis-text); font: 400 0.875rem/1.35 var(--caelestis-font, ui-sans-serif, system-ui, sans-serif);
    /* Only `display` is gated on [open]; layout that survives the exit stays on the base rule,
       because allow-discrete holds `display` but not `place-items` — a closing dialog would
       otherwise snap to the top-left for the whole fade. */
    place-items: center;
    transform-origin: center;
    transform: scale(var(--modal-scale));
    opacity: 0;
    pointer-events: none;
    transition:
      transform var(--modal-close-dur) var(--modal-ease),
      opacity   var(--modal-close-dur) var(--modal-ease),
      overlay   var(--modal-close-dur) var(--modal-ease) allow-discrete,
      display   var(--modal-close-dur) var(--modal-ease) allow-discrete;
    will-change: transform, opacity;
  }
  dialog[open] {
    display: grid;
    transform: scale(1);
    opacity: 1;
    pointer-events: auto;
    transition:
      transform var(--modal-open-dur) var(--modal-ease),
      opacity   var(--modal-open-dur) var(--modal-ease),
      overlay   var(--modal-open-dur) var(--modal-ease) allow-discrete,
      display   var(--modal-open-dur) var(--modal-ease) allow-discrete;
    @starting-style { transform: scale(var(--modal-scale)); opacity: 0; }
  }
  dialog::backdrop { background: rgb(0 0 0 / 0.4); opacity: 0; transition: opacity var(--modal-close-dur) var(--modal-ease), overlay var(--modal-close-dur) var(--modal-ease) allow-discrete, display var(--modal-close-dur) var(--modal-ease) allow-discrete; }
  dialog[open]::backdrop { opacity: 1; transition-duration: var(--modal-open-dur); @starting-style { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) {
    dialog, dialog::backdrop { transition: none !important; }
  }
  .caelestis-shortcut-box { --caelestis-shortcut-max-height: 91.666dvh; display: flex; inline-size: min(91.666vw, 62rem); max-block-size: var(--caelestis-shortcut-max-height); flex-direction: column; overflow: hidden; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius, calc(0.7rem + 1px)); background: var(--caelestis-surface); box-shadow: var(--caelestis-shadow); }
  header { position: sticky; z-index: 4; inset-block-start: 0; display: flex; flex: 0 0 auto; align-items: center; justify-content: space-between; padding: 1rem 1.5rem; border-block-end: 1px solid color-mix(in oklab, var(--caelestis-text) 10%, transparent); background: color-mix(in oklab, var(--caelestis-surface) 88%, transparent); backdrop-filter: blur(12px); }
  h2 { margin: 0; font-size: 1.25rem; font-weight: 700; line-height: 1.4; }
  .content { display: flex; min-block-size: 0; flex: 1; flex-direction: column; overflow-x: hidden; overflow-y: auto; padding: 1rem 1.5rem; }
  .caelestis-shortcut-layout { display: grid; flex: none; grid-template-columns: minmax(20rem, 0.82fr) minmax(27rem, 1.18fr); align-items: stretch; overflow: hidden; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius, calc(0.7rem + 1px)); background: color-mix(in oklab, var(--caelestis-raised-surface) 58%, transparent); }
  .caelestis-keymap { --tt-in-dur: var(--caelestis-duration-quick); --tt-out-dur: var(--caelestis-duration-micro); --tt-scale: var(--caelestis-scale-small); --tt-delay: var(--caelestis-duration-micro); position: relative; isolation: isolate; display: grid; flex: none; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) minmax(6.75rem, auto); gap: 1.5rem; align-items: center; margin: 0; padding: clamp(1.25rem, 2.5vw, 2rem); border-inline-start: 1px solid var(--caelestis-border); background: color-mix(in oklab, var(--caelestis-surface) 30%, transparent); overflow: hidden; }
  .caelestis-keymap-keyboard { --caelestis-key-gap: 0.4em; position: relative; z-index: 2; display: flex; inline-size: 100%; flex-direction: column; gap: var(--caelestis-key-gap); font-size: clamp(0.625rem, 1.1vw, 0.8125rem); }
  .caelestis-keymap-row { display: flex; inline-size: 100%; gap: var(--caelestis-key-gap); }
  .caelestis-keymap-key { display: inline-flex; min-inline-size: 0; block-size: 3em; flex: var(--caelestis-key-units) 1 0; align-items: center; justify-content: center; overflow: hidden; padding: 0 0.125rem; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius, calc(0.7rem + 1px)); background: var(--caelestis-surface); box-shadow: 0 1px 0 var(--caelestis-border), inset 0 -1px 0 color-mix(in oklab, var(--caelestis-text) 8%, transparent); color: var(--caelestis-text); font: 700 1em/1 var(--caelestis-mono-font, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace); white-space: nowrap; opacity: 0.3; transition: opacity var(--tt-in-dur) ease-out, transform var(--tt-in-dur) ease-out; }
  button.caelestis-keymap-key { cursor: help; }
  .caelestis-keymap-key--bound { border-color: color-mix(in oklab, var(--caelestis-primary) 55%, transparent); background: color-mix(in oklab, var(--caelestis-primary) 18%, var(--caelestis-surface)); opacity: 1; }
  .caelestis-keymap-key--bound:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  .caelestis-keymap[data-active-set] .caelestis-keymap-key { opacity: 0.14; }
  .caelestis-keymap[data-active-set] .caelestis-keymap-key[data-active] { opacity: 1; transform: translateY(-2px); }
  .caelestis-keymap-callout { position: relative; z-index: 2; display: grid; min-block-size: 5.5rem; align-items: start; margin: 0; padding-block-start: 1.25rem; border-block-start: 1px solid var(--caelestis-border); text-align: center; }
  .caelestis-keymap-callout-hint, .caelestis-keymap-callout-detail, .caelestis-keymap-callout-sizer { grid-area: 1 / 1; margin: 0; }
  .caelestis-keymap-callout-sizer { visibility: hidden; }
  .caelestis-keymap-callout-hint { color: var(--caelestis-muted-text); font-size: 0.8125rem; line-height: 1.25rem; opacity: 1; transition: opacity var(--tt-out-dur) ease-out; }
  .caelestis-keymap-callout-detail { opacity: 0; transform: scale(var(--tt-scale)); transform-origin: 50% 0; text-align: center; transition: opacity var(--tt-out-dur) ease-out, transform var(--tt-out-dur) ease-out; }
  .caelestis-keymap-callout-detail strong, .caelestis-keymap-callout-sizer strong { display: block; font-size: 0.875rem; line-height: 1.25rem; }
  .caelestis-keymap-callout-detail p, .caelestis-keymap-callout-sizer p { margin: 0.375rem 0 0; color: var(--caelestis-muted-text); font-size: 0.8125rem; line-height: 1.25rem; }
  .caelestis-keymap[data-active-set] .caelestis-keymap-callout-hint { opacity: 0; }
  .caelestis-keymap[data-active-set] .caelestis-keymap-callout-detail { opacity: 1; transform: scale(1); transition-duration: var(--tt-in-dur); transition-delay: var(--tt-delay); }
  .caelestis-keymap-connectors { position: absolute; z-index: 1; inset: 0; inline-size: 100%; block-size: 100%; color: var(--caelestis-primary); opacity: 0; pointer-events: none; transition: opacity var(--tt-out-dur) ease-out; }
  .caelestis-keymap-connectors :global(path) { fill: none; stroke: currentColor; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .caelestis-keymap[data-active-set] .caelestis-keymap-connectors { opacity: 0.55; transition-duration: var(--tt-in-dur); transition-delay: var(--tt-delay); }
  .caelestis-shortcut-groups { display: grid; flex: none; grid-template-columns: minmax(0, 1fr); gap: 1rem; padding: 1rem; }
  .caelestis-shortcut-groups > section + section { padding-block-start: 1rem; border-block-start: 1px solid var(--caelestis-border); }
  .caelestis-shortcut-group-title { margin: 0 0 0.5rem; color: var(--caelestis-text); font-size: 0.75rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
  .caelestis-shortcut-list { display: grid; grid-template-columns: max-content minmax(0, 1fr); align-items: center; gap: 0.25rem 0.75rem; margin: 0; }
  .caelestis-shortcut-list dt, .caelestis-shortcut-list dd { margin: 0; }
  .caelestis-shortcut-list dt { display: flex; justify-content: flex-end; }
  .caelestis-shortcut-list kbd { display: inline-flex; inline-size: fit-content; min-inline-size: 2rem; min-block-size: 1.625rem; align-items: center; justify-content: center; padding-inline: 0.5rem; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius, calc(0.7rem + 1px)); background: var(--caelestis-raised-surface); box-shadow: 0 1px 0 var(--caelestis-border); font: 700 0.75rem/1 var(--caelestis-mono-font, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace); white-space: nowrap; }
  .caelestis-shortcut-list kbd.caelestis-shortcut-unset { border-style: dashed; background: transparent; box-shadow: none; color: var(--caelestis-muted-text); font: 400 0.75rem/1 var(--caelestis-font, ui-sans-serif, system-ui, sans-serif); }
  .caelestis-shortcut-list dd { font-size: 0.875rem; line-height: 1.25rem; }
  .caelestis-shortcut-row-note { display: block; color: var(--caelestis-muted-text); font-size: 0.75rem; line-height: 1rem; }
  .caelestis-shortcut-note { margin-block: 1.25rem 0; color: var(--caelestis-muted-text); font-size: 0.75rem; }
  @media (max-width: 53rem) { .caelestis-shortcut-box { --caelestis-shortcut-max-height: 85dvh; } .caelestis-shortcut-layout { grid-template-columns: 1fr; } .caelestis-keymap { display: none; } }
  @media (prefers-reduced-motion: reduce) { .caelestis-keymap-key, .caelestis-keymap-callout-hint, .caelestis-keymap-callout-detail, .caelestis-keymap-connectors { transition: none !important; } }
</style>
