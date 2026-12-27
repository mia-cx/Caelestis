<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { onDestroy, type Snippet, tick } from 'svelte'
  import { cancelSurfaceClose, closeSurface, prefersReducedMotion, shift, surfaceCloseDurationMs, tokenized } from '../foundations/motion.js'
  import Logo from '../brand/Logo.svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import ModalStyles from '../foundations/ModalStyles.svelte'
  import AppearanceEditor from '../appearance/AppearanceEditor.svelte'
  import TemplateTree from '../tree/TemplateTree.svelte'
  import PanelDrawers from './PanelDrawers.svelte'
  import SettingsPanel from '../settings/SettingsPanel.svelte'
  import type { PanelCrumb, PanelIntent, PanelModel, PanelView } from './model.js'

  let { model, onIntent, rail }: {
    model: PanelModel
    onIntent?: (intent: PanelIntent) => void
    /** The panel's own rail, drawn below the header on its screen-edge side. */
    rail?: Snippet | undefined
  } = $props()
  let width = $state(0)
  let held = false
  let resizing = $state(false)
  let startX = 0
  let startWidth = 0
  let poppedOut = $state(false)
  let closingPopout = $state(false)
  let dialog = $state<HTMLDialogElement>()
  let popoutButton = $state<HTMLButtonElement>()

  /**
   * Morph between the dialog's box and the docked panel's box. The dialog's parent is `.pane`,
   * which sits exactly where the docked panel is, so `from` maps the current box onto it:
   * forward grows the popout out of the docked spot, reverse lands it back on it just as the
   * docked panel re-renders there. `reverse` fills forwards to hold the docked box through the
   * CSS close. Opacity stays 1 so the `@starting-style` fade doesn't ghost it.
   */
  const morph = (target: HTMLDialogElement, reverse: boolean): void => {
    const parent = target.parentElement
    if (prefersReducedMotion() || parent === null) return
    const style = getComputedStyle(target)
    const duration = surfaceCloseDurationMs(target, reverse ? '--modal-close-dur' : '--modal-open-dur')
    const docked = parent.getBoundingClientRect()
    if (duration <= 0 || docked.width === 0 || docked.height === 0) return
    const box = target.getBoundingClientRect()
    const transform = `translate(${docked.left - box.left}px, ${docked.top - box.top}px) scale(${docked.width / box.width}, ${docked.height / box.height})`
    const at = { transform, transformOrigin: 'top left', opacity: 1 }
    const rest = { transform: 'none', transformOrigin: 'top left', opacity: 1 }
    target.animate(reverse ? [rest, at] : [at, rest], {
      duration,
      easing: style.getPropertyValue('--modal-ease') || 'ease-out',
      fill: reverse ? 'forwards' : 'both',
    })
  }

  /**
   * With a rail of its own, the popout isn't modal: a modal sits in the top layer, above anything
   * the host places over the rail's slots, and makes the rest of the page inert. A backdrop stands
   * in for the modal's. Without a rail, it's modal, since only the top layer keeps it whole inside a
   * transformed, clipping host, such as the box of Wplace's alliance editor.
   */
  const modal = $derived(rail === undefined)

  // The host hears about the popout after it opens and before it closes, so it can follow the rail.
  $effect(() => {
    if (poppedOut && !closingPopout && dialog != null && !dialog.open) {
      if (modal) dialog.showModal()
      else dialog.show()
      emit({ type: 'popout', open: true })
      morph(dialog, false)
    }
  })

  onDestroy(() => { if (dialog != null) cancelSurfaceClose(dialog) })

  // Edit layout arranges the docked panel's rail, which a popped-out menu would cover.
  $effect(() => { if (model.editingLayout && poppedOut) dock() })

  const dock = (): void => {
    if (closingPopout || dialog == null) return
    closingPopout = true
    emit({ type: 'popout', open: false })
    morph(dialog, true)
    dialog.close()
    closeSurface(dialog, () => {
      poppedOut = false
      closingPopout = false
      void tick().then(() => popoutButton?.focus())
    })
  }

  /**
   * Escape docks the popout in every browser, unless something inside used it first, such as a menu
   * closing. Some of those listen on the window, after the popout hears the key, so the check waits
   * until the key has reached every listener.
   */
  const dockOnEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    setTimeout(() => { if (!event.defaultPrevented) dock() })
  }

  /** Map navigation, file pickers, placement, claiming and flying act on the canvas. */
  const returnsToCanvas = (intent: PanelIntent): boolean => {
    switch (intent.type) {
      case 'tree':
      case 'favourites-tree':
        return 'returnToCanvas' in intent.intent && intent.intent.returnToCanvas
      case 'region-claim':
      case 'presence-fly':
      case 'claim-fly':
        return true
      default:
        return false
    }
  }

  /** The popout docks before anything that acts on the canvas. */
  const forward = (intent: PanelIntent): void => {
    if (poppedOut && returnsToCanvas(intent)) void dock()
    emit(intent)
  }

  $effect(() => { width = model.width })

  /** Popped out, the tree stays in front and Settings or Appearance open in a sidebar beside it. */
  const mainView = $derived(poppedOut ? 'tree' : model.view)
  const sideView = $derived(poppedOut && model.view !== 'tree' ? model.view : undefined)

  /** Grid browsing lives in the popout; the docked sidebar offers only the tree. */
  const tree = $derived(model.tree === undefined || poppedOut ? model.tree : { ...model.tree, displayMode: undefined })

  const clamp = (value: number): number =>
    Math.min(model.maxWidth, Math.max(model.minWidth, Math.round(value)))

  const emit = (intent: PanelIntent): void => onIntent?.(intent)

  /**
   * Side-by-side page slide between views (transitions.dev 08). Forward — tree → anything, or
   * settings ↔ appearance — enters from +distance-large and exits toward -distance-large; coming
   * back to the tree reverses it. `dir` reads the current view, so the outgoing page picks the
   * same direction as the incoming one. Distance and blur come from the motion tokens; the
   * duration is resolved per node by `tokenized`.
   */
  const page = tokenized(shift, '--caelestis-duration-fast')
  const pageDir = $derived(mainView === 'tree' ? -1 : 1)

  const navigate = (view: PanelView): void => {
    emit({ type: 'navigate', view: model.view === view ? 'tree' : view })
  }

  /** Which way the inner edge grows the panel: leftwards when it docks right, rightwards when left. */
  const growth = $derived(model.side === 'left' ? 1 : -1)

  const keydown = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0
    if (step === 0) return
    event.preventDefault()
    held = true
    width = clamp(width + growth * step)
    emit({ type: 'resize-preview', width })
  }

  const commit = (): void => {
    if (!held && !resizing) return
    held = false
    resizing = false
    emit({ type: 'resize-commit', width })
  }

  const pointerdown = (event: PointerEvent): void => {
    if (!event.isPrimary || event.button !== 0 || resizing) return
    event.preventDefault()
    resizing = true
    startX = event.clientX
    startWidth = width
    // Move and up are read from the window, so capture only carries the drag past the page's edge.
    // A pointer that has already ended cannot be captured, which the browser reports as a DOMException.
    if (!(event.currentTarget instanceof Element)) return
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch (error) { if (!(error instanceof DOMException)) throw error }
  }

  const pointermove = (event: PointerEvent): void => {
    if (!resizing) return
    width = clamp(startWidth + growth * (event.clientX - startX))
    emit({ type: 'resize-preview', width })
  }

  const viewTitle = (view: PanelView): string =>
    view === 'tree' ? (model.title ?? 'Caelestis') : view === 'settings' ? m.panel_settings() : m.panel_appearance()

  /**
   * The pages open inside Settings. The header leads back one page at a time, naming the page it
   * goes back to rather than showing a full trail.
   */
  let settingsPath = $state<PanelCrumb[]>([])
  $effect(() => {
    if (model.view === 'tree') settingsPath = []
  })
  const pathOf = (view: PanelView): readonly PanelCrumb[] => (view === 'settings' ? settingsPath : [])
  const currentTitle = (view: PanelView): string => pathOf(view).at(-1)?.title ?? viewTitle(view)
  const previousTitle = (view: PanelView): string => {
    const path = pathOf(view)
    return path.length === 0 ? viewTitle('tree') : (path.at(-2)?.title ?? viewTitle(view))
  }
  const goBack = (view: PanelView): void => {
    const path = pathOf(view)
    if (path.length === 0) emit({ type: 'navigate', view: 'tree' })
    else settingsPath = path.slice(0, -1)
  }
</script>

<svelte:window onpointermove={pointermove} onpointerup={commit} onpointercancel={commit} />

{#snippet contents()}
<section class="panel caelestis-panel-surface" class:editing-layout={model.editingLayout} class:rail-only={model.railOnly} aria-label="Caelestis">
  {#if !poppedOut && model.minWidth < model.maxWidth}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class:resizing
    class:end={model.side === 'left'}
    class="resize"
    role="separator"
    aria-label={m.panel_resize()}
    aria-orientation="vertical"
    aria-valuenow={width}
    aria-valuemin={model.minWidth}
    aria-valuemax={model.maxWidth}
    tabindex="0"
    onkeydown={keydown}
    onkeyup={commit}
    onblur={commit}
    onpointerdown={pointerdown}
  ></div>
  {/if}

  <!-- Three groups, left to right: where you are (back, mark, title), utilities that act on the
       map or the window (reload, pop out), and the views you can go to (appearance, settings),
       with Close set apart at the end. -->
  <header>
    {#if mainView !== 'tree'}
      {@render backLink(mainView)}
    {:else}
      <Logo />
    {/if}
    <h2>{currentTitle(mainView)}</h2>
    <div class="group">
      <Button label={m.panel_reload_tiles()} kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'reload-tiles' })}>
        <Icon name="reset" />
      </Button>
      <Button bind:element={popoutButton} label={poppedOut ? m.panel_return_to_sidebar() : m.panel_pop_out()} popup={poppedOut ? undefined : 'dialog'} kind="ghost" size="small" iconOnly onclick={() => { if (poppedOut) void dock(); else poppedOut = true }}>
        <Icon name={poppedOut ? 'dock' : 'popout'} />
      </Button>
    </div>
    <!-- With a rail of its own, the panel's Appearance and Settings buttons live at its foot. -->
    {#if !model.rail}
      <div class="group">
        <Button label={m.panel_appearance()} kind="ghost" size="small" iconOnly pressed={model.view === 'appearance'} onclick={() => navigate('appearance')}>
          <Icon name="tune" />
        </Button>
        {#if model.showSettings !== false}
          <Button label={m.panel_settings()} kind="outline" size="small" iconOnly pressed={model.view === 'settings'} onclick={() => navigate('settings')}>
            <Icon name="settings" />
          </Button>
        {/if}
      </div>
    {/if}
    <Button label={m.common_close()} kind="ghost" size="small" iconOnly onclick={() => { if (poppedOut) void dock(); else emit({ type: 'close' }) }}>
      <Icon name="close" />
    </Button>
  </header>

  <!-- Below the header: the rail on the screen-edge side, a popped-out menu's Settings or
       Appearance sidebar beside it, then the main view. -->
  <div class="main" class:rail-end={model.side === 'right'}>
  {#if rail !== undefined}
    <nav class="rail" aria-label={m.panel_controls()}>{@render rail()}</nav>
  {/if}
  {#if sideView !== undefined}
    <aside class="sidebar" aria-label={viewTitle(sideView)}>
      <div class="sidebar-head">
        {#if pathOf(sideView).length > 0}{@render backLink(sideView)}{/if}
        <h3>{currentTitle(sideView)}</h3>
        <Button label={m.panel_close_view({ view: viewTitle(sideView) })} kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'navigate', view: 'tree' })}>
          <Icon name="close" />
        </Button>
      </div>
      {@render viewContents(sideView)}
    </aside>
  {/if}
  <div class="body">
    {#each [mainView] as view (view)}
      <div class="page" in:page|global={{ distance: '--caelestis-distance-large', dx: pageDir, blur: '--caelestis-blur-small' }} out:page|global={{ distance: '--caelestis-distance-large', dx: -pageDir, blur: '--caelestis-blur-small' }}>
        {@render viewContents(view)}
      </div>
    {/each}
  </div>
  </div>
</section>
{/snippet}

{#snippet backLink(view: PanelView)}
  <button class="back" type="button" aria-label={m.panel_back_to({ view: previousTitle(view) })} onclick={() => goBack(view)}>
    <Icon name="arrowBack" size="1rem" /><span>{previousTitle(view)}</span>
  </button>
{/snippet}

{#snippet viewContents(view: PanelView)}
  {#if view === 'tree' && tree !== undefined}
    <TemplateTree model={tree} onIntent={(intent) => forward({ type: 'tree', intent })} />
    {#if model.drawers !== undefined}
      <PanelDrawers model={model.drawers} onIntent={forward} />
    {/if}
  {:else if view === 'appearance' && model.appearance !== undefined}
    <AppearanceEditor model={model.appearance} onIntent={(intent) => emit({ type: 'appearance', intent })} />
  {:else if view === 'settings' && model.settings !== undefined}
    <SettingsPanel model={model.settings} bind:path={settingsPath} onIntent={(intent) => emit({ type: 'settings', intent })} />
  {/if}
{/snippet}

<ModalStyles />

{#if poppedOut}
  <!-- Escape docks; the backdrop is for the pointer. A modal's own close request would close it
       without docking, so the modal leaves Escape to `dockOnEscape` too, and a click on its
       `::backdrop` lands on the dialog itself. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  {#if !modal}<div class="backdrop" class:closing={closingPopout} onclick={() => void dock()}></div>{/if}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <!-- A modal popout leaves the page's filter behind in the top layer, so it takes the root's copy of Wplace's colour-blind filter. -->
  <dialog bind:this={dialog} class="caelestis-modal" data-caelestis-top-layer={modal ? '' : undefined} aria-label={m.panel_menu()} onkeydown={dockOnEscape} oncancel={(event) => event.preventDefault()} onclick={(event) => { if (modal && event.target === dialog) void dock() }}>
    {@render contents()}
  </dialog>
{:else}
  <div class="docked">{@render contents()}</div>
{/if}

<style>
  .docked { block-size: 100%; min-block-size: 0; }
  /* The popout morphs out of the docked panel instead of scaling, so it only fades. */
  dialog {
    --modal-open-dur: var(--caelestis-duration-medium);
    --modal-close-dur: var(--caelestis-duration-fast);
    --modal-scale: none;
    position: fixed; inset: 0; inline-size: 96vw; block-size: 96dvh; max-inline-size: none; max-block-size: none; margin: auto; padding: 0; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius); overflow: visible; color: inherit; background: transparent;
  }
  dialog .panel { border-radius: var(--caelestis-radius); }
  /* The modal backdrop's look, from ModalStyles, timed like the popout. */
  .backdrop {
    position: fixed; inset: 0; background: rgb(0 0 0 / 0.4);
    transition: opacity var(--caelestis-duration-medium) var(--caelestis-ease-smooth-out);
    @starting-style { opacity: 0; }
  }
  .backdrop.closing { opacity: 0; pointer-events: none; transition-duration: var(--caelestis-duration-fast); }
  @media (prefers-reduced-motion: reduce) { .backdrop { transition: none; } }
  .panel { container: panel / inline-size; }
  .panel { --caelestis-content-inset: 1rem; position: relative; display: flex; flex-direction: column; min-block-size: 0; block-size: 100%; overflow: hidden; border-radius: var(--panel-radius, var(--caelestis-radius)); background: var(--caelestis-surface); color: var(--caelestis-text); box-shadow: var(--panel-shadow, var(--caelestis-shadow)); }
  header { display: flex; flex: 0 0 auto; align-items: center; gap: 0.5rem; padding: 0.75rem 1rem 0.75rem 1.25rem; border-block-end: 1px solid var(--caelestis-border); }
  h2 { flex: 1; min-inline-size: 0; margin: 0; overflow: hidden; font: 700 1rem/1.25 var(--caelestis-font); text-overflow: ellipsis; white-space: nowrap; }
  /* A group's buttons sit together; a hairline after each keeps them apart from the next. */
  .group { display: flex; flex-shrink: 0; align-items: center; gap: 0.125rem; padding-inline-end: 0.5rem; border-inline-end: 1px solid var(--caelestis-border); }
  /* Below the header: the rail on the screen-edge side, then the current view. */
  .main { display: flex; flex: 1; min-block-size: 0; }
  .main.rail-end { flex-direction: row-reverse; }
  /* Wplace's rail rhythm: 8px from the screen edge, a button gap between buttons. */
  /* On a short screen the rail scrolls, so its foot stays in reach. A scrollbar would narrow it. */
  .rail { display: flex; flex: none; flex-direction: column; align-items: center; gap: 0.75rem; padding: 0.5rem; overflow-y: auto; scrollbar-width: none; }
  .body { display: grid; flex: 1; min-block-size: 0; min-inline-size: 0; }
  /* Edit layout dims the panel like the map; its rail's controls stay lit (see Panel.element). */
  .editing-layout > header, .editing-layout .body, .editing-layout .sidebar { filter: brightness(0.4) saturate(0.7); }
  .rail-only > header, .rail-only > .resize, .rail-only .body, .rail-only .sidebar { display: none; }
  /* The host says how much room it has above edit layout's bar. It scrolls past that. Empty, it's
     still as wide and as tall as one button, to take a drop. */
  .rail-only .rail { inline-size: 100%; max-block-size: var(--rail-room); min-block-size: 3.5rem; box-sizing: border-box; }
  .sidebar { display: flex; flex: none; flex-direction: column; inline-size: min(28rem, 45%); min-block-size: 0; }
  .sidebar-head { display: flex; flex: none; align-items: center; gap: 0.5rem; padding: 0.5rem 0.5rem 0 var(--caelestis-content-inset); }
  h3 { flex: 1; margin: 0; font: 700 0.875rem/1.25 var(--caelestis-font); }
  /* Back to the previous page, named, rather than a full trail. */
  .back { display: inline-flex; flex: 0 1 auto; align-items: center; gap: 0.25rem; min-inline-size: 0; max-inline-size: 40%; block-size: 2rem; margin-inline-start: -0.375rem; padding-inline: 0.375rem; border: 0; border-radius: var(--caelestis-radius); background: transparent; color: var(--caelestis-muted-text); font: 400 0.875rem/1 var(--caelestis-font); cursor: pointer; }
  .back span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (hover: hover) { .back:hover { background: color-mix(in oklab, var(--caelestis-text) 6%, transparent); color: var(--caelestis-text); } }
  .back:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  /* Outgoing and incoming pages share one grid cell so the swap never shifts layout. */
  .page { grid-area: 1 / 1; display: flex; flex-direction: column; min-block-size: 0; min-inline-size: 0; }
  .resize { position: absolute; inset-block: 0; inset-inline-start: 0; z-index: 1; inline-size: 6px; cursor: ew-resize; }
  .resize.end { inset-inline: auto 0; }
  .resize:hover::after, .resize.resizing::after, .resize:focus-visible::after { content: ''; position: absolute; inset: 0 2px 0 1px; border-radius: var(--caelestis-pill-radius); background: var(--caelestis-primary); opacity: 0.5; }
  .resize:focus-visible { outline: none; }
  /* Too narrow for the title and every control on one row: the title row keeps back or the mark,
     the title and Close; the two groups move to a second row beneath it. */
  @container panel (max-width: 24rem) {
    header { flex-wrap: wrap; row-gap: 0.5rem; padding-inline: 0.75rem 0.5rem; }
    h2 { flex-basis: calc(100% - 5rem); }
    .group { order: 1; }
    .group:last-of-type { border-inline-end: 0; }
  }
</style>
