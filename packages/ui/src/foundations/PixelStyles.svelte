<!--
  Wplace's pixel chrome for the shared roles, gated on the `data-caelestis-style` attribute the
  host paints. Every chrome rule lives behind `:host([data-caelestis-style='pixel'])`, or for a
  page's own DOM behind an ancestor with that attribute, so classic surfaces and the frontend
  (which never sets the attribute) are untouched. Every element renders this, and the frontend
  never does, so it also carries the theme defaults and the border-box reset. The timelapse renders
  it once for its own DOM.
-->
<script lang="ts">
  import BevelStyles from './BevelStyles.svelte'
  import ThemeDefaults from './ThemeDefaults.svelte'
</script>

<ThemeDefaults />
<BevelStyles />

<style>
  /* No scroll area hands a gesture on to the page. Chromium latches a gesture to the scroller that
     takes it, so a flick up at the top of a list would otherwise send the flick back down to the
     unscrollable page, and the list wouldn't move. */
  :global(:host *) { box-sizing: border-box; overscroll-behavior: contain; }

  /* Notched frame: a 2px ink border drawn as four edge gradients, corners left open. Surfaces
     also take it in a page's own DOM under a `data-caelestis-style="pixel"` ancestor: the
     timelapse's menus and panels. */
  :global(:host([data-caelestis-style='pixel']) :is(.caelestis-surface, .caelestis-panel-surface, .caelestis-menu)),
  :global([data-caelestis-style='pixel'] :is(.caelestis-surface, .caelestis-panel-surface, .caelestis-menu)),
  :global(:host([data-caelestis-style='pixel']) select.caelestis-select::picker(select)) {
    --pixel-edge: 2px;
    --pixel-inner: calc(100% - var(--pixel-edge) * 2);
    border: var(--pixel-edge) solid transparent;
    background:
      linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) top center / var(--pixel-inner) var(--pixel-edge),
      linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) bottom center / var(--pixel-inner) var(--pixel-edge),
      linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) left center / var(--pixel-edge) var(--pixel-inner),
      linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) right center / var(--pixel-edge) var(--pixel-inner),
      linear-gradient(var(--surface-fill, var(--caelestis-surface)), var(--surface-fill, var(--caelestis-surface))) center / var(--pixel-inner) 100%,
      linear-gradient(var(--surface-fill, var(--caelestis-surface)), var(--surface-fill, var(--caelestis-surface))) center / 100% var(--pixel-inner);
    background-repeat: no-repeat;
    background-origin: border-box;
    background-clip: border-box;
    border-radius: 0;
    box-shadow: var(--caelestis-popover-shadow);
    backdrop-filter: none;
  }
  /* Wplace's .modal-box: a deeper edge with an inner bottom-right shade. */
  :global(:host([data-caelestis-style='pixel']) .caelestis-panel-surface),
  :global([data-caelestis-style='pixel'] .caelestis-panel-surface) {
    --pixel-edge: 3px;
    box-shadow: inset -3px -3px 0 var(--caelestis-border), var(--caelestis-shadow);
  }
  /* Fields, like the checkbox and slider, also take pixel chrome in a page's own DOM under a
     `data-caelestis-style="pixel"` ancestor: the product site's forms. */
  :global(:host([data-caelestis-style='pixel']) :is(.caelestis-field, select.caelestis-select)),
  :global([data-caelestis-style='pixel'] :is(.caelestis-field, select.caelestis-select)) {
    border: 2px solid var(--caelestis-pixel-ink);
    border-radius: 0;
    background-color: var(--caelestis-surface);
    box-shadow: inset 3px 3px 0 var(--caelestis-pixel-field-shade);
  }
  :global(:host([data-caelestis-style='pixel']) :is(.caelestis-field:focus-within, .caelestis-field:focus, select.caelestis-select:focus)),
  :global([data-caelestis-style='pixel'] :is(.caelestis-field:focus-within, .caelestis-field:focus, select.caelestis-select:focus)) {
    border-color: var(--caelestis-primary);
    outline: 2px solid var(--caelestis-primary);
    outline-offset: 2px;
  }
  :global(:host([data-caelestis-style='pixel']) .caelestis-field)::placeholder,
  :global(:host([data-caelestis-style='pixel']) .caelestis-field ::placeholder),
  :global([data-caelestis-style='pixel'] .caelestis-field)::placeholder {
    color: var(--caelestis-muted-text);
  }
  :global(:host([data-caelestis-style='pixel']) .caelestis-badge) {
    border-color: var(--caelestis-pixel-ink);
    border-radius: 0;
    box-shadow: none;
  }

  @media (forced-colors: active) {
    :global(:host([data-caelestis-style='pixel']) :is(.caelestis-surface, .caelestis-panel-surface, .caelestis-menu, .caelestis-field, .caelestis-badge)),
    :global([data-caelestis-style='pixel'] :is(.caelestis-surface, .caelestis-panel-surface, .caelestis-menu)),
    :global(:host([data-caelestis-style='pixel']) select.caelestis-select),
    :global([data-caelestis-style='pixel'] :is(.caelestis-field, select.caelestis-select)),
    :global(:host([data-caelestis-style='pixel']) select.caelestis-select::picker(select)) {
      border-color: CanvasText;
      background: Canvas;
      color: CanvasText;
      box-shadow: none;
    }
  }
</style>
