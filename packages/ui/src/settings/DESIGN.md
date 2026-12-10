# Features

The Features page, second at the top level after Servers, switches whole features on or off. Its
row summary reads "All on" or "12 of 15 on". The page lists the host's features under short group
headings in the keyboard page's heading style, one switch row each, labelled for the on state.
A row carries a hint only where its label alone doesn't say what switching it off takes away.
The host owns the list, so a new feature adds no markup here.

# Notification settings

Keep notification choices in one section between Painting and Contribution. Reuse the existing
section header, setting rows, and native checkbox toggles at the panel's current density.
Each category has an independent switch. The section states that delivery stays inside Wplace;
the action-feedback hint explains that errors and warnings remain visible.

The colour-order select uses DaisyUI select geometry and a themed native picker. Its label and
control wrap onto separate lines in narrow panels, so both full option labels remain readable.
Use the shared menu styling described in ../foundations/MENUS.md.

# Keyboard shortcuts

One section between Contribution and Diagnostics lists every rebindable action under Painting and
Overlay headings, in the order the shortcut reference uses. Each row is the action name, a key
control showing the current chord as `kbd` (or "Not set"), and a clear button that keeps its space
while hidden. Selecting the key control starts recording: it shows "Press a key…", carries the
shared key-capture attribute so the userscript fires no shortcut, and Escape cancels. A bare
modifier waits for the rest of the chord. The section header holds one Reset action, enabled only
while any binding differs from its default. One status line under the list names the action that
lost a key when a chord moved.

# Dangerous settings

The last section holds every feature that simulates input on Wplace's controls, which trips flags in
Pawtect, Wplace's anticheat. Its intro says what the flags mean and that everything there is off by
default. Each feature is one switch row: what it does in the hint, then a "Trips:" line listing its flags as code. A
switch that extends another is disabled until that one is on. Hints show the shortcut keys they use as `kbd`, as currently bound. Shortcut rows stay plain key bindings, and a row whose action does nothing without its switch is greyed out and disabled;
the shortcut reference notes a shortcut whose switch is off.

# Global settings

`GlobalSettings.svelte` holds the sections that apply to every Wplace tab: Notifications,
Contribution, Painters, Map, Wplace performance, Diagnostics, and Accessibility. The Settings view places
each between its own sections, with Map at the top of its Painting page; the extension's toolbar popup (`caelestis-extension-settings`) shows
them in that order under a version line, with the same rows and copy. Accessibility appears only in
the popup, because on the page those switches live in Wplace's own Accessibility settings. The
Userscript updates row is absent wherever the model leaves `notifyUpdates` out, as the extension does.
