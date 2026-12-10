<!-- Shared by bits-ui calendars and range calendars: put `caelestis-calendar` on the root and the
  `calendar-*` classes on its parts. A `calendar-dot` inside a day marks it, as for days with data. -->
<style>
  :global(.caelestis-calendar) { justify-self: center; inline-size: min(100%, 18rem); }
  :global(.caelestis-calendar .calendar-header) { display: flex; align-items: center; justify-content: space-between; margin-block-end: 0.5rem; }
  :global(.caelestis-calendar .calendar-heading) { font-weight: 600; }
  :global(.caelestis-calendar .calendar-nav) { display: grid; place-items: center; inline-size: 2rem; block-size: 2rem; padding: 0; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius); background: var(--caelestis-raised-surface); color: inherit; cursor: pointer; }
  :global(.caelestis-calendar .calendar-nav:disabled) { opacity: 0.5; cursor: not-allowed; }
  :global(.caelestis-calendar .calendar-grid) { inline-size: 100%; border-collapse: collapse; table-layout: fixed; }
  :global(.caelestis-calendar .calendar-weekday) { padding-block-end: 0.25rem; color: var(--caelestis-muted-text); font-size: 0.75rem; font-weight: normal; }
  :global(.caelestis-calendar .calendar-cell) { padding: 1px 0; text-align: center; }
  :global(.caelestis-calendar .calendar-day) { position: relative; display: grid; place-items: center; inline-size: 100%; block-size: 2.25rem; border-radius: var(--caelestis-radius); color: inherit; font-variant-numeric: tabular-nums; cursor: pointer; user-select: none; }
  :global(.caelestis-calendar .calendar-day:hover) { background: var(--caelestis-raised-surface); }
  :global(.caelestis-calendar .calendar-day[data-outside-month]) { color: var(--caelestis-muted-text); opacity: 0.5; }
  :global(.caelestis-calendar .calendar-day[data-today]) { box-shadow: inset 0 0 0 1px var(--caelestis-border); }
  :global(.caelestis-calendar .calendar-day:is([data-range-middle], [data-highlighted])) { border-radius: 0; background: color-mix(in oklab, var(--caelestis-primary) 18%, transparent); }
  :global(.caelestis-calendar .calendar-day:is([data-selected]:not([data-range-middle]), [data-selection-start], [data-selection-end])) { background: var(--caelestis-primary); color: var(--caelestis-primary-content); }
  :global(.caelestis-calendar .calendar-day:focus-visible) { outline: 2px solid var(--caelestis-focus); outline-offset: 1px; }
  :global(.caelestis-calendar .calendar-day:is([data-disabled], [data-unavailable])) { color: var(--caelestis-muted-text); opacity: 0.45; cursor: not-allowed; }
  :global(.caelestis-calendar .calendar-day:is([data-disabled], [data-unavailable]):hover) { background: none; }
  :global(.caelestis-calendar .calendar-dot) { position: absolute; inset-block-end: 0.25rem; inset-inline-start: 50%; inline-size: 0.25rem; block-size: 0.25rem; translate: -50% 0; border-radius: 50%; background: var(--caelestis-primary); }
  :global(.caelestis-calendar .calendar-day[data-selected] .calendar-dot) { background: var(--caelestis-primary-content); }
  :global(:host([data-caelestis-style='pixel']) .caelestis-calendar .calendar-dot) { border-radius: 0; }
</style>
