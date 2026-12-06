<script lang="ts">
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
  import type { PanelIntent, PanelModel, PanelView } from './model.js'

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

  // The host hears about the modal after it opens and before it closes, so anything it needs to
  // show above the popout, such as toasts, can move into the dialog while it exists.
  $effect(() => {
    if (poppedOut && !closingPopout && dialog != null && !dialog.open) {
      dialog.showModal()
      emit({ type: 'popout', open: true })
      morph(dialog, false)
    }
  })

  onDestroy(() => { if (dialog != null) cancelSurfaceClose(dialog) })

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
    view === 'tree' ? (model.title ?? 'Caelestis') : view === 'settings' ? 'Settings' : 'Appearance'
  const title = $derived(viewTitle(mainView))
</script>

<svelte:window onpointermove={pointermove} onpointerup={commit} onpointercancel={commit} />

{#snippet contents()}
<section class="panel caelestis-panel-surface" aria-label="Caelestis">
  {#if !poppedOut && model.minWidth < model.maxWidth}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class:resizing
    class:end={model.side === 'left'}
    class="resize"
    role="separator"
    aria-label="Resize panel"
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
      <Button label="Back to templates" kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'navigate', view: 'tree' })}>
        <Icon name="arrowBack" />
      </Button>
    {:else}
      <Logo />
    {/if}
    <h2>{title}</h2>
    <div class="group">
      <Button label="Reload tiles" kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'reload-tiles' })}>
        <Icon name="reset" />
      </Button>
      <Button bind:element={popoutButton} label={poppedOut ? 'Return to sidebar' : 'Pop out menu'} popup={poppedOut ? undefined : 'dialog'} kind="ghost" size="small" iconOnly onclick={() => { if (poppedOut) void dock(); else poppedOut = true }}>
        <Icon name={poppedOut ? 'dock' : 'popout'} />
      </Button>
    </div>
    <!-- With a rail of its own, the panel's Appearance and Settings buttons live at its foot. -->
    {#if !model.rail}
      <div class="group">
        <Button label="Appearance" kind="ghost" size="small" iconOnly pressed={model.view === 'appearance'} onclick={() => navigate('appearance')}>
          <Icon name="tune" />
        </Button>
        {#if model.showSettings !== false}
          <Button label="Settings" kind="outline" size="small" iconOnly pressed={model.view === 'settings'} onclick={() => navigate('settings')}>
            <Icon name="settings" />
          </Button>
        {/if}
      </div>
    {/if}
    <Button label="Close" kind="ghost" size="small" iconOnly onclick={() => { if (poppedOut) void dock(); else emit({ type: 'close' }) }}>
      <Icon name="close" />
    </Button>
  </header>

  <!-- Below the header: the rail on the screen-edge side, a popped-out menu's Settings or
       Appearance sidebar beside it, then the main view. -->
  <div class="main" class:rail-end={model.side === 'right'}>
  {#if rail !== undefined}
    <nav class="rail" aria-label="Caelestis controls">{@render rail()}</nav>
  {/if}
  {#if sideView !== undefined}
    <aside class="sidebar" aria-label={viewTitle(sideView)}>
      <div class="sidebar-head">
        <h3>{viewTitle(sideView)}</h3>
        <Button label={`Close ${viewTitle(sideView)}`} kind="ghost" size="small" iconOnly onclick={() => emit({ type: 'navigate', view: 'tree' })}>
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

{#snippet viewContents(view: PanelView)}
  {#if view === 'tree' && tree !== undefined}
    <TemplateTree model={tree} onIntent={(intent) => forward({ type: 'tree', intent })} />
    {#if model.drawers !== undefined}
      <PanelDrawers model={model.drawers} onIntent={forward} />
    {/if}
  {:else if view === 'appearance' && model.appearance !== undefined}
    <AppearanceEditor model={model.appearance} onIntent={(intent) => emit({ type: 'appearance', intent })} />
  {:else if view === 'settings' && model.settings !== undefined}
    <SettingsPanel model={model.settings} onIntent={(intent) => emit({ type: 'settings', intent })} />
  {/if}
{/snippet}

<ModalStyles />

{#if poppedOut}
  <dialog bind:this={dialog} class="caelestis-modal" aria-label="Caelestis menu" oncancel={(event) => { event.preventDefault(); void dock() }} onclick={(event) => { if (event.target === dialog) void dock() }}>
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
  .rail { display: flex; flex: none; flex-direction: column; align-items: center; gap: 0.75rem; padding: 0.5rem; }
  .body { display: grid; flex: 1; min-block-size: 0; min-inline-size: 0; }
  .sidebar { display: flex; flex: none; flex-direction: column; inline-size: min(28rem, 45%); min-block-size: 0; }
  .sidebar-head { display: flex; flex: none; align-items: center; gap: 0.5rem; padding: 0.5rem 0.5rem 0 var(--caelestis-content-inset); }
  h3 { flex: 1; margin: 0; font: 700 0.875rem/1.25 var(--caelestis-font); }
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
