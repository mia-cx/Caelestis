<!-- The extension opts in per shadow host. The product site renders this once for its links; a
     page's own DOM opts in under a `data-caelestis-style="pixel"` ancestor (the timelapse). -->
<style>
  /*
   * Wplace's .btn bevel: an ink frame plus light top/left and dark bottom/right faces, drawn
   * over --bevel-fill. States only change the --bevel-* inputs; the component then re-asserts
   * `background: var(--bevel-stack)` so the stack still beats its own classic `background:`.
   */
  :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button)) {
    --bevel-size: var(--caelestis-bevel-size, 2rem);
    --bevel-frame-width: clamp(2px, calc(var(--bevel-size) / 8 - 3px), 3px);
    --bevel-depth: clamp(3px, calc(var(--bevel-size) / 8), 7px);
    --bevel-frame: var(--caelestis-pixel-ink);
    --bevel-color: var(--caelestis-pixel-button);
    --bevel-fill: var(--bevel-color);
    --bevel-light: var(--caelestis-pixel-button-light);
    --bevel-dark: var(--caelestis-pixel-button-shade);
    --bevel-top: var(--bevel-light);
    --bevel-bottom: var(--bevel-dark);
    --bevel-inner: calc(100% - var(--bevel-frame-width) * 2);
    --bevel-image: linear-gradient(var(--bevel-fill), var(--bevel-fill));
    /* no-repeat + border-box live inside each layer so `background: var(--bevel-stack)` alone
       re-asserts the full picture — a bare shorthand would reset them and the frame would tile. */
    --bevel-stack:
      linear-gradient(var(--bevel-frame), var(--bevel-frame)) top center / var(--bevel-inner) var(--bevel-frame-width) no-repeat border-box,
      linear-gradient(var(--bevel-frame), var(--bevel-frame)) bottom center / var(--bevel-inner) var(--bevel-frame-width) no-repeat border-box,
      linear-gradient(var(--bevel-frame), var(--bevel-frame)) left center / var(--bevel-frame-width) var(--bevel-inner) no-repeat border-box,
      linear-gradient(var(--bevel-frame), var(--bevel-frame)) right center / var(--bevel-frame-width) var(--bevel-inner) no-repeat border-box,
      linear-gradient(var(--bevel-top), var(--bevel-top)) left var(--bevel-frame-width) top var(--bevel-frame-width) / var(--bevel-inner) calc(var(--bevel-depth) - var(--bevel-frame-width)) no-repeat border-box,
      linear-gradient(var(--bevel-top), var(--bevel-top)) left var(--bevel-frame-width) top var(--bevel-frame-width) / calc(var(--bevel-depth) - var(--bevel-frame-width)) var(--bevel-inner) no-repeat border-box,
      linear-gradient(var(--bevel-bottom), var(--bevel-bottom)) right var(--bevel-frame-width) bottom var(--bevel-frame-width) / var(--bevel-inner) calc(var(--bevel-depth) - var(--bevel-frame-width)) no-repeat border-box,
      linear-gradient(var(--bevel-bottom), var(--bevel-bottom)) right var(--bevel-frame-width) bottom var(--bevel-frame-width) / calc(var(--bevel-depth) - var(--bevel-frame-width)) var(--bevel-inner) no-repeat border-box,
      var(--bevel-image) center / var(--bevel-inner) 100% no-repeat border-box,
      var(--bevel-image) center / 100% var(--bevel-inner) no-repeat border-box;
    border-color: transparent;
    border-radius: 0;
    background: var(--bevel-stack);
    box-shadow: none;
    text-shadow: none;
    transition-property: color, opacity;
  }
  :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button):hover:not(:disabled, [disabled], [aria-disabled='true'], [aria-pressed='true'], [aria-checked='true'])) {
    --bevel-fill: color-mix(in srgb, var(--bevel-color) 90%, white);
    background: var(--bevel-stack);
  }
  :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button):active:not(:disabled, [disabled], [aria-disabled='true'])) {
    --bevel-top: var(--bevel-dark);
    --bevel-bottom: var(--bevel-light);
    background: var(--bevel-stack);
  }
  /* Wplace .game-button[aria-pressed=true]: a soft primary fill under a primary frame. A chosen
     radio among bevelled choices reads the same. */
  :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button):is([aria-pressed='true'], [aria-checked='true']):not(:disabled, [disabled], [aria-disabled='true'])) {
    --bevel-color: color-mix(in srgb, var(--caelestis-primary) 18%, var(--caelestis-surface));
    --bevel-light: color-mix(in srgb, var(--caelestis-primary) 35%, var(--caelestis-surface));
    --bevel-dark: color-mix(in srgb, var(--caelestis-primary) 80%, black);
    --bevel-frame: var(--caelestis-primary);
    --bevel-top: var(--bevel-dark);
    --bevel-bottom: var(--bevel-light);
    color: var(--caelestis-text);
    background: var(--bevel-stack);
  }
  :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button):is(:disabled, [disabled], [aria-disabled='true'])) {
    --bevel-fill: var(--caelestis-raised-surface);
    --bevel-frame: color-mix(in srgb, var(--caelestis-text) 25%, var(--caelestis-raised-surface));
    --bevel-top: transparent;
    --bevel-bottom: transparent;
    background: var(--bevel-stack);
    color: color-mix(in srgb, var(--caelestis-text) 45%, var(--caelestis-raised-surface));
    filter: none;
  }
  :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button):focus-visible) {
    outline: 2px solid var(--caelestis-primary);
    outline-offset: 2px;
  }

  @media (forced-colors: active) {
    :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button)),
    :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button):hover:not(:disabled, [disabled], [aria-disabled='true'], [aria-pressed='true'], [aria-checked='true'])) {
      border: 2px solid ButtonText;
      background: ButtonFace;
      color: ButtonText;
      box-shadow: none;
    }
    :global(:is(:host([data-caelestis-style='pixel']) .caelestis-bevel, [data-caelestis-style='pixel'] .caelestis-bevel, :root .pixel-button):is(:active, [aria-pressed='true'], [aria-checked='true']):not(:disabled, [disabled], [aria-disabled='true'])) {
      background: Highlight;
      color: HighlightText;
    }
  }
</style>
