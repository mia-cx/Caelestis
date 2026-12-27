<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { isMenuDock, type ItemSize, type LayoutRect, pressMotion } from '@caelestis/shared'
  import Button from '../foundations/Button.svelte'
  import Choices from '../foundations/Choices.svelte'
  import Icon from '../foundations/Icon.svelte'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { selectFace } from '../foundations/select-face.js'
  import RailControl from '../rail/RailControl.svelte'
  import type { EditLayoutIntent, EditLayoutModel, EditLayoutSide } from './model.js'

  let { model, onIntent }: { model: EditLayoutModel; onIntent: (intent: EditLayoutIntent) => void } =
    $props()

  /** Overflow carets point away from their dock. */
  const CARET = { down: 'expandMore', up: 'expandLess', left: 'chevronLeft', right: 'chevronRight' } as const
  const SIZE_NAMES: Readonly<Record<ItemSize, string>> = { s: m.layout_size_small(), m: m.layout_size_medium(), l: m.layout_size_large() }
  /** Holding an item this long without moving opens its size and Hide. */
  const LONG_PRESS_MS = 500
  /** Space between a popover and what it opens from, and from the viewport's edge. */
  const POPOVER_GAP = 8
  /** The least of the bar that shows, however little room there is: enough to scroll it by touch. */
  const BAR_LEAST = 160

  let bar = $state<HTMLElement | null>()
  let tray = $state<HTMLElement>()
  let toolbar = $state<HTMLElement>()
  let overflowMenu = $state<HTMLElement>()

  const box = (rect: LayoutRect): string =>
    `left: ${rect.x}px; top: ${rect.y}px; width: ${rect.w}px; height: ${rect.h}px;`

  const overTray = (x: number, y: number): boolean => {
    const bounds = tray?.getBoundingClientRect()
    return bounds !== undefined && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
  }

  /**
   * Pressing a chip, a size or Hide leaves focus where it is, so an open menu stays open while an
   * item is carried into it or changed in it.
   */
  const keepFocus = (event: MouseEvent): void => event.preventDefault()

  /** Set after a drag or long press, so the click that ends it doesn't press the item. */
  let dragged = false

  /**
   * A press on an item or chip: past the threshold it drags, unless it's a finger swiping up or down
   * an item that `swipes`, which leaves the item to the rail's scrolling. An item held still opens
   * its size and Hide, as a right click does, the same with a mouse or a finger in every browser. An
   * item let go without either was clicked, and the click reaches it untouched. Followed on the
   * window, since a chip can leave the tray under the pointer.
   */
  const press = (event: PointerEvent, id: string, from: 'item' | 'chip', swipes = false): void => {
    if (event.button !== 0) return
    if (from === 'chip') {
      event.preventDefault()
      event.stopPropagation()
    }
    const start = { x: event.clientX, y: event.clientY }
    const scrolls = swipes && event.pointerType === 'touch'
    let moved = false
    let held = false
    const hold =
      from === 'item'
        ? setTimeout(() => {
            held = true
            onIntent({ type: 'select', id })
          }, LONG_PRESS_MS)
        : undefined
    const release = (): void => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      clearTimeout(hold)
    }
    const move = (next: PointerEvent): void => {
      if (!moved) {
        const motion = pressMotion(start, { x: next.clientX, y: next.clientY })
        if (motion === 'press') return
        if (motion === 'swipe' && scrolls) return release()
      }
      moved = true
      clearTimeout(hold)
      onIntent({ type: 'drag', id, from, grab: start, x: next.clientX, y: next.clientY, overTray: overTray(next.clientX, next.clientY) })
    }
    const end = (last: PointerEvent): void => {
      release()
      dragged = moved || held
      if (last.type === 'pointercancel') onIntent({ type: 'dismiss' })
      else if (moved) onIntent({ type: 'drop' })
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
  }

  let stage = $state<HTMLElement>()
  /** The item under the pointer, outlined as its handle would be on hover. */
  let hovered = $state<string>()

  const within = (rect: LayoutRect, x: number, y: number): boolean =>
    x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h

  const itemAt = (x: number, y: number) =>
    model.items.find(({ id, rect }) => id !== model.dragging && within(rect, x, y))

  const isMenu = (dock: EditLayoutModel['zones'][number]['dock']): boolean => dock !== 'group' && isMenuDock(dock)

  /** Whether a menu's docks show, and (x, y) is outside all of them. */
  const outsideMenu = (x: number, y: number): boolean => {
    const docks = model.zones.filter((zone) => isMenu(zone.dock))
    return docks.length > 0 && !docks.some((zone) => within(zone.rect, x, y))
  }

  /** Input that starts or acts on something. Moves and releases only follow a press. */
  const GUARDED = ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'auxclick', 'contextmenu', 'wheel', 'dragstart'] as const

  /**
   * While editing, the items under the handles stay live: a click on one does what it always does,
   * a drag moves it, and a right click opens its size and Hide. Everything else outside this
   * overlay takes no input, and pressing there dismisses the open popover.
   *
   * A menu's dock shows while its menu holds focus, and a press moves focus. Pressing an item
   * outside the menu leaves focus where it is, so the menu stays open for it to be dropped into.
   * Wheel and touch input over an open menu still scroll it, so its lower docks can be reached.
   *
   * A modal dialog an item opens, such as Wplace's Search, takes its own input wherever it draws:
   * while it's open, the browser keeps input from the rest of the page.
   */
  $effect(() => {
    if (!model.editing) return
    const guard = (event: Event): void => {
      const path = event.composedPath()
      if (stage !== undefined && path.includes(stage)) return
      if (path.some((node) => node instanceof Element && node.matches(':modal'))) return
      const point = 'changedTouches' in event ? (event as TouchEvent).changedTouches[0] : (event as MouseEvent)
      const item = point === undefined ? undefined : itemAt(point.clientX, point.clientY)
      const block = (): void => {
        event.stopImmediatePropagation()
        if (event.cancelable) event.preventDefault()
      }
      if (event.type === 'dragstart') return block()
      if (item === undefined) {
        // A press in the open menu leaves it open, and the menu still scrolls; the page under it
        // just doesn't hear about either.
        const inMenu = point !== undefined && model.scrollable?.some((rect) => within(rect, point.clientX, point.clientY)) === true
        const popover = model.toolbar !== undefined || model.overflowMenu !== undefined
        if (event.type === 'pointerdown' && (!inMenu || popover)) onIntent({ type: 'dismiss' })
        if (inMenu && (event.type === 'wheel' || event.type === 'touchstart')) return event.stopImmediatePropagation()
        return block()
      }
      if (event.type === 'contextmenu') {
        block()
        onIntent({ type: 'select', id: item.id })
      } else if (event.type === 'click' && (dragged || item.pressable === false)) {
        dragged = false
        block()
      } else if (event.type === 'pointerdown') {
        dragged = false
        if (model.toolbar !== undefined || model.overflowMenu !== undefined) onIntent({ type: 'dismiss' })
        press(event as PointerEvent, item.id, 'item', item.swipes)
      } else if (event.type === 'mousedown' && point !== undefined && outsideMenu(point.clientX, point.clientY)) {
        event.preventDefault()
      }
    }
    const hover = (event: PointerEvent): void => {
      hovered = itemAt(event.clientX, event.clientY)?.id
    }
    for (const type of GUARDED) window.addEventListener(type, guard, { capture: true, passive: false })
    window.addEventListener('pointermove', hover, true)
    return () => {
      for (const type of GUARDED) window.removeEventListener(type, guard, true)
      window.removeEventListener('pointermove', hover, true)
      hovered = undefined
    }
  })

  /** Sets a popover past its anchor on `side`, inside the viewport. */
  const placeBeside = (node: HTMLElement, anchor: LayoutRect, side: EditLayoutSide): void => {
    const width = node.offsetWidth
    const height = node.offsetHeight
    const x =
      side === 'left' ? anchor.x - width - POPOVER_GAP
      : side === 'right' ? anchor.x + anchor.w + POPOVER_GAP
      : anchor.x + anchor.w / 2 - width / 2
    const y =
      side === 'up' ? anchor.y - height - POPOVER_GAP
      : side === 'down' ? anchor.y + anchor.h + POPOVER_GAP
      : anchor.y + anchor.h / 2 - height / 2
    const maxX = window.innerWidth - POPOVER_GAP - width
    const maxY = window.innerHeight - POPOVER_GAP - height
    node.style.left = `${Math.max(POPOVER_GAP, Math.min(x, maxX))}px`
    node.style.top = `${Math.max(POPOVER_GAP, Math.min(y, maxY))}px`
  }

  $effect(() => {
    if (toolbar !== undefined && model.toolbar !== undefined)
      placeBeside(toolbar, model.toolbar.anchor, model.toolbar.side)
  })
  $effect(() => {
    if (overflowMenu !== undefined && model.overflowMenu !== undefined)
      placeBeside(overflowMenu, model.overflowMenu.anchor, model.overflowMenu.side)
  })
  // The bar sits in the middle, below the panel's rail on a phone, and steps past an open group it
  // would cover, as one is there. Where the screen ends before it does, it scrolls.
  $effect(() => {
    // Null once edit layout has closed and taken it away.
    if (bar == null) return
    // Measured whole, which loses how far it's scrolled.
    const scrolled = bar.scrollTop
    bar.style.maxHeight = ''
    const { offsetWidth: width, offsetHeight: height } = bar
    const x = (window.innerWidth - width) / 2
    // Over the rail rather than off the screen: Done and Cancel stay in reach, and the moon hides the rail.
    const from = Math.min(model.barFrom ?? 0, window.innerHeight - Math.min(height, BAR_LEAST) - POPOVER_GAP)
    const middle = Math.max(from, (window.innerHeight - height) / 2)
    const group = model.zones.find((zone) => zone.dock === 'group')?.rect
    const covers =
      group !== undefined &&
      group.x < x + width && group.x + group.w > x && group.y < middle + height && group.y + group.h > middle
    const below = covers ? group.y + group.h + POPOVER_GAP : middle
    const above = covers ? group.y - POPOVER_GAP - height : middle
    const top = below + height > window.innerHeight && above >= from ? above : below
    bar.style.top = `${top}px`
    bar.style.maxHeight = `${window.innerHeight - top - POPOVER_GAP}px`
    bar.scrollTop = scrolled
  })
</script>

<MenuStyles />

<div class="stage" class:editing={model.editing} bind:this={stage}>
  {#if model.editing}
    {#each model.zones as zone (zone.dock)}
      <div class="zone" class:surface={zone.dock === 'rail' || isMenu(zone.dock)} class:target={zone.target} style={box(zone.rect)}></div>
    {/each}
    {#if model.guide !== undefined}<div class="guide" style={box(model.guide)}></div>{/if}
    <!-- The pointer passes through handles to the items under them; keys open their size and Hide. -->
    {#each model.items as item (item.id)}
      <button
        type="button"
        class="handle {item.owner}"
        class:hovered={hovered === item.id}
        class:selected={model.selected === item.id}
        class:grouping={model.grouping === item.id}
        class:dragging={model.dragging === item.id}
        style={box(item.rect)}
        aria-label={item.label}
        onclick={() => onIntent({ type: 'select', id: item.id })}
      ></button>
    {/each}
  {/if}

  {#each model.overflow as dock (dock.dock)}
    <div class="overflow" style={box(dock.rect)} role="presentation" onclick={() => onIntent({ type: 'overflow', dock: dock.dock })}>
      <RailControl model={{ icon: CARET[dock.side], label: m.layout_more(), popup: 'menu', expanded: dock.open, pressed: dock.open }} />
    </div>
  {/each}

  {#if model.editing}
    <section class="bar caelestis-menu" aria-label={m.layout_edit()} bind:this={bar}>
      {#if model.layouts !== undefined}
        {@const layouts = model.layouts}
        {@const name = layouts.items.find((layout) => layout.id === layouts.active)?.name ?? ''}
        <h2>{m.layout_title()}</h2>
        <div class="layouts">
          <select
            class="caelestis-select"
            aria-label={m.layout_title()}
            value={layouts.active}
            {@attach (select) => {
              // The face copies the name when it's made, so a new name needs a new one.
              void name
              return selectFace(select)
            }}
            onchange={(event) => onIntent({ type: 'layout-switch', id: event.currentTarget.value })}
          >
            {#each layouts.items as layout (layout.id)}<option value={layout.id}>{layout.name}</option>{/each}
          </select>
          <Button label={m.layout_new()} kind="ghost" size="small" iconOnly onclick={() => onIntent({ type: 'layout-new' })}><Icon name="add" /></Button>
          <Button label={m.layout_duplicate()} kind="ghost" size="small" iconOnly onclick={() => onIntent({ type: 'layout-duplicate' })}><Icon name="duplicate" /></Button>
          <Button label={m.layout_delete()} kind="danger-ghost" size="small" iconOnly disabled={layouts.items.length === 1} onclick={() => onIntent({ type: 'layout-delete' })}><Icon name="trash" /></Button>
        </div>
        <label class="name">
          <span>{m.layout_name()}</span>
          <!-- Keys never get past edit layout, so the name commits as it's typed. -->
          <input
            class="caelestis-field caelestis-field-look"
            value={name}
            oninput={(event) => onIntent({ type: 'layout-rename', name: event.currentTarget.value })}
          />
        </label>
      {/if}
      <h2>{m.layout_hidden()}</h2>
      <div class="tray" class:target={model.trayTarget} bind:this={tray}>
        {#each model.hidden as chip (chip.id)}
          <button type="button" class="chip caelestis-bevel" onpointerdown={(event) => press(event, chip.id, 'chip')} onmousedown={keepFocus}>{chip.label}</button>
        {:else}
          <span class="empty">{m.layout_drag_to_hide()}</span>
        {/each}
      </div>
      <div class="actions">
        <Button label={m.common_reset()} kind="ghost" size="small" onclick={() => onIntent({ type: 'reset' })} />
        <Button label={m.common_cancel()} size="small" onclick={() => onIntent({ type: 'cancel' })} />
        <Button label={m.common_done()} kind="primary" size="small" onclick={() => onIntent({ type: 'done' })} />
      </div>
    </section>

    {#if model.toolbar !== undefined}
      {@const item = model.toolbar}
      <div class="pop caelestis-menu" role="dialog" tabindex="-1" aria-label={item.label} bind:this={toolbar} onmousedown={keepFocus}>
        <strong>{item.label}</strong>
        {#if item.sizes.length > 0}
          <Choices
            label={m.layout_size()}
            options={(['s', 'm', 'l'] as const).map((size) => ({ id: size, label: size.toUpperCase(), title: SIZE_NAMES[size], disabled: !item.sizes.includes(size) }))}
            active={item.size}
            onChoose={(size) => onIntent({ type: 'size', id: item.id, size })}
          />
        {/if}
        {#if item.hideable}
          <Button label={m.layout_hide()} kind="ghost" size="small" onclick={() => onIntent({ type: 'hide', id: item.id })} />
        {/if}
        {#if item.ungroups !== undefined}
          <Button label={item.ungroups === 'group' ? m.layout_ungroup() : m.layout_take_out()} kind="ghost" size="small" onclick={() => onIntent({ type: 'ungroup', id: item.id })} />
        {/if}
        {#if item.groupWith.length > 0}
          <!-- Its picker needs the press that `keepFocus` would cancel. -->
          <select
            class="caelestis-select"
            aria-label={m.layout_group_with()}
            value=""
            onmousedown={(event) => event.stopPropagation()}
            onchange={(event) => onIntent({ type: 'group', id: item.id, with: event.currentTarget.value })}
          >
            <option value="" disabled hidden>{m.layout_group_with()}</option>
            {#each item.groupWith as other (other.id)}<option value={other.id}>{other.label}</option>{/each}
          </select>
        {/if}
      </div>
    {/if}

    {#if model.overflowMenu !== undefined}
      <div class="pop caelestis-menu" role="dialog" aria-label={m.layout_more()} bind:this={overflowMenu}>
        {#each model.overflowMenu.items as chip (chip.id)}
          <button type="button" class="chip caelestis-bevel" onpointerdown={(event) => press(event, chip.id, 'chip')} onmousedown={keepFocus}>{chip.label}</button>
        {/each}
      </div>
    {/if}
  {/if}
</div>

<style>
  .stage { position: fixed; inset: 0; pointer-events: none; font: 400 0.875rem/1.35 var(--caelestis-font); color: var(--caelestis-text); }
  .stage.editing { touch-action: none; user-select: none; }
  .overflow, .handle, .zone, .guide, .pop { position: absolute; }
  .overflow, .bar, .pop { pointer-events: auto; }

  .zone { border: 2px dashed rgb(255 255 255 / 0.45); border-radius: var(--caelestis-radius); pointer-events: none; }
  .zone.target { border-style: solid; border-color: white; background: rgb(255 255 255 / 0.12); }
  /* The panel's rail and a menu's dock sit on their own surface, not the dimmed map. */
  .zone.surface { border-color: color-mix(in oklab, var(--caelestis-text) 40%, transparent); }
  .zone.surface.target { border-color: var(--caelestis-primary); background: color-mix(in oklab, var(--caelestis-primary) 12%, transparent); }
  .guide { border: 2px dotted var(--caelestis-primary); pointer-events: none; }

  .handle { padding: 0; border: 0; border-radius: var(--caelestis-radius); background: transparent; pointer-events: none; }
  /* A corner marker tells Wplace's controls from Caelestis's. */
  .handle::before { content: ''; position: absolute; inset-block-start: -4px; inset-inline-start: -4px; inline-size: 8px; block-size: 8px; border: 2px solid var(--caelestis-pixel-ink); background: white; }
  .handle.caelestis::before { background: var(--caelestis-primary); }
  @media (hover: hover) { .handle.hovered { outline: 2px solid rgb(255 255 255 / 0.7); outline-offset: 2px; } }
  .handle.grouping { outline: 3px solid var(--caelestis-primary); outline-offset: 3px; background: color-mix(in oklab, var(--caelestis-primary) 35%, transparent); }
  .handle.selected, .handle:focus-visible { outline: 3px solid var(--caelestis-primary); outline-offset: 3px; }

  .bar { position: absolute; inset-inline-start: 50%; translate: -50% 0; box-sizing: border-box; overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y; display: flex; flex-direction: column; gap: 0.5rem; /* On a phone, clear of the docks on both sides. */ inline-size: min(22rem, max(100% - 7.5rem, 15rem)); padding: 0.75rem; box-shadow: var(--caelestis-popover-shadow); }
  h2 { margin: 0; font: 600 0.75rem/1 var(--caelestis-font); color: var(--caelestis-muted-text); }
  .layouts { display: flex; gap: 0.25rem; align-items: center; }
  .layouts select { flex: 1; min-inline-size: 0; }
  .name { display: flex; gap: 0.5rem; align-items: center; margin-block-end: 0.25rem; font-size: 0.8125rem; }
  .name input { flex: 1; min-inline-size: 0; block-size: 2rem; padding-inline: 0.5rem; color: var(--caelestis-text); font: inherit; }
  .tray { display: flex; flex-wrap: wrap; gap: 0.375rem; align-items: center; min-block-size: 3rem; padding: 0.375rem; border: 2px dashed var(--caelestis-border); border-radius: var(--caelestis-radius); }
  .tray.target { border-color: var(--caelestis-primary); background: color-mix(in oklab, var(--caelestis-primary) 10%, transparent); }
  .empty { padding-inline: 0.25rem; color: var(--caelestis-muted-text); font-size: 0.75rem; }
  .actions { display: flex; gap: 0.5rem; justify-content: flex-end; }

  .chip { overflow: hidden; max-inline-size: 100%; text-overflow: ellipsis; white-space: nowrap; block-size: 2rem; padding-inline: 0.625rem; border: var(--caelestis-border-width) solid var(--caelestis-border); border-radius: var(--caelestis-radius); background: var(--caelestis-raised-surface); color: var(--caelestis-text); font: 600 0.75rem/1 var(--caelestis-font); cursor: grab; touch-action: none; }

  .pop { z-index: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; max-inline-size: 18rem; padding: 0.5rem; box-shadow: var(--caelestis-popover-shadow); }
  .pop select { flex-basis: 100%; }
  .pop strong { flex-basis: 100%; font: 600 0.8125rem/1.2 var(--caelestis-font); }

  @media (prefers-reduced-motion: no-preference) {
    .handle, .zone {
      transition-property: left, top, width, height;
      transition-duration: var(--caelestis-duration-fast);
      transition-timing-function: var(--caelestis-ease-smooth-out);
    }
    .handle.dragging { transition: none; }
  }
</style>
