<!--
  The theme values every component starts from: on each custom element's host, and on the page
  root when the frontend renders this once in its layout. `:where()` keeps them at zero
  specificity, so any host theme overrides them (the userscript paints radius, fonts and shadows
  per Wplace style, the frontend sets its own radius). The motion scale is the transitions.dev
  one, prefixed so Tailwind's own --ease-* never shadows it.

  Defaulted here: geometry (radii, border width, depth, touch target), fonts, motion, and the classic shadows.
  Every host sets the colour tokens of `CaelestisThemeTokens` itself; none has a default.

  Optional hooks a host may set, each read with its own fallback by one component:
  `--caelestis-track-pattern` (ProgressMeter's track background), `--caelestis-meter-size` and
  `--caelestis-meter-small-size` (ProgressMeter's percentage text), `--caelestis-checkbox-frame`
  (the pixel checkbox's frame, the ink by default).
-->
<style>
  :global(:where(:root, :host)) {
    --caelestis-radius: calc(0.7rem + 1px);
    --caelestis-pill-radius: 999px;
    --caelestis-border-width: 1px;
    --caelestis-depth: 1;
    --caelestis-font: ui-sans-serif, system-ui, sans-serif;
    --caelestis-mono-font: ui-monospace, monospace;
    --caelestis-touch-target: 2.5rem;
    --caelestis-shadow: 0 24px 80px rgb(0 0 0 / 0.35);
    --caelestis-popover-shadow: 0 1px 2px rgb(0 0 0 / 0.12), 0 10px 24px -6px rgb(0 0 0 / 0.28);
    --caelestis-duration-stagger: 40ms;
    --caelestis-duration-micro: 80ms;
    --caelestis-duration-quick: 150ms;
    --caelestis-duration-fast: 250ms;
    --caelestis-duration-medium: 350ms;
    --caelestis-ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1);
    --caelestis-ease-bounce: cubic-bezier(0.34, 1.36, 0.64, 1);
    --caelestis-distance-micro: 4px;
    --caelestis-distance-small: 6px;
    --caelestis-distance-base: 8px;
    --caelestis-distance-medium: 12px;
    --caelestis-distance-large: 30px;
    --caelestis-scale-large: 0.96;
    --caelestis-scale-medium: 0.97;
    --caelestis-scale-small: 0.98;
    --caelestis-scale-tiny: 0.99;
    --caelestis-blur-small: 2px;
  }
</style>
