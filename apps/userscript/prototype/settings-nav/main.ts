// PROTOTYPE, throwaway: answers "nested settings as pages or as accordions?" (#1210, map #1205).
// Two variants over one content tree, switched by ?variant=pages|accordions, the bar, or ←/→.
// Everything lives in memory and resets on reload. Labels and defaults come from the real source.
import bell from '@iconify-icons/pixelarticons/bell'
import brush from '@iconify-icons/pixelarticons/brush'
import bug from '@iconify-icons/pixelarticons/bug'
import chevronDown from '@iconify-icons/pixelarticons/chevron-down'
import chevronLeft from '@iconify-icons/pixelarticons/chevron-left'
import chevronRight from '@iconify-icons/pixelarticons/chevron-right'
import close from '@iconify-icons/pixelarticons/close'
import colorsSwatch from '@iconify-icons/pixelarticons/colors-swatch'
import eye from '@iconify-icons/pixelarticons/eye'
import grid from '@iconify-icons/pixelarticons/grid'
import infoBox from '@iconify-icons/pixelarticons/info-box'
import keyboard from '@iconify-icons/pixelarticons/keyboard'
import lock from '@iconify-icons/pixelarticons/lock'
import mapIcon from '@iconify-icons/pixelarticons/map'
import moon from '@iconify-icons/pixelarticons/moon'
import server from '@iconify-icons/pixelarticons/server'
import shield from '@iconify-icons/pixelarticons/shield'
import speedFast from '@iconify-icons/pixelarticons/speed-fast'
import target from '@iconify-icons/pixelarticons/target'
import trash from '@iconify-icons/pixelarticons/trash'
import users from '@iconify-icons/pixelarticons/users'
import warningBox from '@iconify-icons/pixelarticons/warning-box'
import {
  type KeyBinding,
  keyBindingFromStroke,
  keyBindingLabel,
  SHORTCUT_IDS,
  SHORTCUTS,
  type ShortcutId,
  type ShortcutPlatform,
  SIMULATED_INPUT,
  SIMULATED_INPUT_IDS,
  simulatedPartOf,
  WPLACE_PALETTE,
} from '@caelestis/shared'
import {
  activeColourPreset,
  APPEARANCE_CONTROLS,
  COLOUR_PRESETS,
  type ColourPresetId,
  DEFAULT_APPEARANCE,
  hiddenForPreset,
  PIXEL_STYLE_PRESETS,
  pixelStylePresetOf,
  pixelStylePresetPatch,
} from '../../../../packages/ui/src/appearance/values.ts'

type Icon = { body: string; width?: number; height?: number }
const svg = (icon: Icon, cls = '') =>
  `<svg class="${cls}" viewBox="0 0 ${icon.width ?? 24} ${icon.height ?? 24}" fill="currentColor" aria-hidden="true">${icon.body}</svg>`
const esc = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

// ---- State ------------------------------------------------------------------------------------

/** Copied from wplace-switches.ts, whose module reads storage on import. */
const PATCHES = [
  ['hover-canvas', 'Stop idle redraws', 'Wplace redraws the whole map every frame for its hover crosshair, even when nothing moves. The crosshair still follows the pointer.'],
  ['highlight-order', 'Settle event outlines', "Stops Wplace re-sorting the event outline's layers on every map update, which also kept the map redrawing."],
  ['tile-refresh', 'Download changed tiles only', 'Every few seconds, checks each visible tile and downloads only the ones that changed. Every tile is still downloaded again about once a minute.'],
  ['draft-refresh', 'Reload drafted tiles only', 'Placing or erasing a draft pixel reloads only the tiles whose drafts changed, not every visible tile.'],
  ['pick-tile', 'Pick from loaded tiles', "Wplace's colour picker reads the tile already on screen instead of downloading it again."],
  ['capture-dedupe', 'Skip identical tile reads', "Caelestis skips re-reading a tile's pixels when Wplace downloads an identical copy."],
  ['marker-animations', 'Pause hidden marker animations', "Stops the event marker's animations while it is hidden, zoomed in."],
] as const

type Value = boolean | number | string
const { hiddenColours: _hidden, ...appearanceDefaults } = DEFAULT_APPEARANCE
const DEFAULTS: Readonly<Record<string, Value>> = {
  notifyRegressions: false,
  notifyGriefing: false,
  notifyUpdates: true,
  notifyActivity: false,
  showPresence: true,
  showPresenceViewports: true,
  fillPresenceViewports: true,
  showPresenceClaims: true,
  showPresenceClaimsOnlyWhilePainting: false,
  sharePresence: true,
  reportPaints: true,
  shareTiles: true,
  colourNavigationOrder: 'unpainted-first',
  falseType: true,
  cursors: true,
  theme: 'light',
  markerBudget: 16384,
  debugLogging: false,
  performanceProfiling: false,
  onlySelectedColour: false,
  ...Object.fromEntries(SIMULATED_INPUT_IDS.map((id) => [`sim:${id}`, false])),
  ...Object.fromEntries(PATCHES.map(([id]) => [`patch:${id}`, true])),
  ...(appearanceDefaults as Record<string, Value>),
}
const values: Record<string, Value> = { ...DEFAULTS }
const on = (key: string) => values[key] === true

const platform: ShortcutPlatform = /Mac|iPhone|iPad/.test(navigator.platform) ? 'mac' : 'windows-linux'
const defaultBindings = (id: ShortcutId) => [...SHORTCUTS[id].defaults]
const bindings = Object.fromEntries(SHORTCUT_IDS.map((id) => [id, defaultBindings(id)])) as Record<ShortcutId, KeyBinding[]>
const bindingText = (id: ShortcutId) => bindings[id].map((b) => keyBindingLabel(b, platform)).join(' or ')
const customisedKeys = () => SHORTCUT_IDS.filter((id) => bindingText(id) !== defaultBindings(id).map((b) => keyBindingLabel(b, platform)).join(' or '))
let recording: ShortcutId | null = null

/** A painter who owns a few premium colours, so Owned differs from Free. */
const OWNED = new Set(WPLACE_PALETTE.filter((c) => c.kind === 'premium').slice(0, 5).map((c) => c.index))
let hidden: number[] = []

type AccessToken = { id: number; label: string; scope: 'read' | 'report' | 'admin'; created?: string; bootstrap?: true }
let nextToken = 4
const tokens: AccessToken[] = [
  { id: 1, label: 'Server admin', scope: 'admin', bootstrap: true },
  { id: 2, label: 'Paris alliance', scope: 'report', created: '12 Nov' },
  { id: 3, label: 'Read-only mirror', scope: 'read', created: '3 Oct' },
]
const removedTokens: string[] = []
const createdTokens: string[] = []

// ---- Content tree, written once and drawn by both variants -----------------------------------

type Format = 'percent' | 'degrees' | 'pixels' | 'decimal-pixels'
const FORMAT: Record<Format, (value: number) => string> = {
  percent: (v) => `${Math.round(v * 100)}%`,
  degrees: (v) => `${Math.round(v)}°`,
  pixels: (v) => `${Math.round(v)}px`,
  'decimal-pixels': (v) => `${Number(v.toFixed(2))}px`,
}
interface Common { depth?: number; when?: () => boolean }
type Leaf =
  | ({ t: 'switch'; key: string; label: string; hint?: string; extra?: () => string } & Common)
  | ({ t: 'slider'; key: string; label: string; min: number; max: number; step: number; format: Format } & Common)
  | ({ t: 'select'; key: string; label: string; hint?: string; options: readonly (readonly [Value, string])[] } & Common)
  | ({ t: 'choice'; name: string; label: string; options: readonly (readonly [string, string])[]; active: () => string | null; pick: (id: string) => void } & Common)
  | ({ t: 'colour'; key: string; label: string; same?: string } & Common)
  | { t: 'note'; text: string }
  | { t: 'custom'; html: () => string }
interface Page { t: 'page'; id: string; title: string; icon: Icon; danger?: true; summary?: () => string; children: Node[] }
interface Group { t: 'group'; title: string; children: Node[] }
type Node = Page | Group | Leaf

const page = (id: string, title: string, icon: Icon, children: Node[], extra: Partial<Page> = {}): Page =>
  ({ t: 'page', id, title, icon, children, ...extra })
const toggle = (key: string, label: string, hint?: string, more: Partial<Common> = {}): Leaf =>
  ({ t: 'switch', key, label, hint, ...more })
const slider = (key: string, more: Common = {}): Leaf => {
  const control = APPEARANCE_CONTROLS.find((each) => each.key === key)!
  return { t: 'slider', key, label: control.label, min: control.min, max: control.max, step: control.step, format: control.format as Format, ...more }
}
const count = (keys: readonly string[]) => keys.filter(on).length

const SERVER = { name: 'Example templates', url: 'https://templates.example.org', version: '1.16.0' }

const serverRows = () => `
  <div class="row"><span class="row-text"><span>Connected</span><small>Your token can change this server.</small></span><span class="badge">${SERVER.version}</span></div>
  <div class="row field-row"><input class="input input-sm" type="password" placeholder="••••••••" aria-label="Your access token for this server" data-fid="server-token"><button class="btn btn-sm btn-primary" data-act="toast" data-msg="Token updated" data-fid="server-update">Update</button></div>`
const tokenRows = () =>
  tokens.map((token) => `
    <div class="row"><span class="row-text"><span>${esc(token.label)}</span><small>${token.bootstrap ? "admin · set in the server's environment" : `${token.scope} · ${token.created}`}</small></span>
    ${token.bootstrap ? '' : `<button class="btn btn-sm btn-ghost btn-square" aria-label="Delete ${esc(token.label)}" data-act="revoke" data-token="${token.id}" data-fid="revoke-${token.id}">${svg(trash)}</button>`}</div>`).join('') + `
  <div class="row field-row"><input class="input input-sm" id="new-token-label" maxlength="128" placeholder="Who is it for?" aria-label="New token label" data-fid="new-token-label">
    <select class="select select-sm" id="new-token-scope" aria-label="New token scope"><option value="read">Read</option><option value="report" selected>Report</option><option value="admin">Admin</option></select>
    <button class="btn btn-sm btn-primary" data-act="create-token" data-fid="create-token">Create</button></div>`

const keyRows = (category: 'Painting' | 'Overlay') =>
  SHORTCUT_IDS.filter((id) => SHORTCUTS[id].category === category).map((id) => {
    const part = simulatedPartOf(id)
    const inert = part !== undefined && 'inert' in part && !on(`sim:${part.id}`)
    const keys = recording === id
      ? '<span class="muted">Press a key…</span>'
      : bindings[id].length === 0 ? '<span class="muted">Not set</span>'
      : bindings[id].map((b) => `<kbd class="kbd kbd-sm">${esc(keyBindingLabel(b, platform))}</kbd>`).join('<span class="muted"> or </span>')
    return `<div class="row key-row${inert ? ' off' : ''}"><span class="row-text"><span>${esc(SHORTCUTS[id].label)}</span></span>
      <button class="key-btn${recording === id ? ' recording' : ''}" data-record="${id}" ${inert ? 'disabled' : ''} aria-label="Change key for ${esc(SHORTCUTS[id].label)}">${keys}</button></div>`
  }).join('')

const dangerHint = (id: (typeof SIMULATED_INPUT_IDS)[number]) =>
  SIMULATED_INPUT[id].hint.map((part) =>
    typeof part === 'string' ? esc(part)
    : 'fixed' in part ? `<kbd class="kbd kbd-xs">${part.fixed}</kbd>`
    : `<kbd class="kbd kbd-xs">${esc(bindingText(part.key) || 'not set')}</kbd>`).join('')

const palette = () => `<div class="palette" role="group" aria-label="Visible colours">${WPLACE_PALETTE.map((colour) => {
  const visible = !hidden.includes(colour.index)
  return `<button class="swatch${visible ? '' : ' hidden-colour'}" style="--c:${colour.hex}" data-swatch="${colour.index}" aria-pressed="${visible}" aria-label="${esc(colour.name)}, ${colour.kind}" title="${esc(colour.name)} · ${colour.kind}"></button>`
}).join('')}</div>`

const profile = () => !on('performanceProfiling') ? '' : `
  <div class="row profile"><div class="metrics">
    <div><span>Caelestis CPU</span><strong>1.4 ms/frame</strong></div>
    <div><span>GPU</span><strong>0.9 ms/frame</strong></div>
    <div><span>Known buffers</span><strong>18.2 MB</strong></div>
    <div class="profile-actions"><button class="btn btn-xs" data-act="toast" data-msg="Profile reset">Reset</button><button class="btn btn-xs" data-act="toast" data-msg="Report copied">Copy report</button></div>
  </div></div>`

const SETTINGS: Page = page('settings', 'Settings', moon, [
  page('servers', 'Servers', server, [
    { t: 'custom', html: () => `<div class="row field-row"><input class="input input-sm" type="url" placeholder="https://templates.example.org" aria-label="Server address" data-fid="add-server"><button class="btn btn-sm btn-primary" data-act="toast" data-msg="Adding a server is not wired in the prototype" data-fid="add-server-btn">Add</button></div>` },
    page('server', SERVER.name, server, [
      { t: 'custom', html: serverRows },
      page('tokens', 'Access tokens', lock, [{ t: 'custom', html: tokenRows }], { summary: () => `${tokens.length}` }),
      { t: 'custom', html: () => `<div class="row"><button class="btn btn-sm btn-error btn-outline" data-act="toast" data-msg="Disconnect is not wired in the prototype">Disconnect</button></div>` },
    ], { summary: () => 'Connected' }),
  ], { summary: () => '1 server' }),
  page('notifications', 'Notifications', bell, [
    { t: 'note', text: 'Toast messages inside Wplace only.' },
    toggle('notifyRegressions', 'Template regressions', 'When a template loses progress.'),
    toggle('notifyGriefing', 'Sustained griefing', 'When damage to a template continues.'),
    toggle('notifyUpdates', 'Userscript updates', 'When a new Caelestis version is available.'),
    toggle('notifyActivity', 'Action feedback', 'Progress and success messages. Errors and action warnings always appear.'),
  ], { summary: () => `${count(['notifyRegressions', 'notifyGriefing', 'notifyUpdates', 'notifyActivity'])} on` }),
  page('painters', 'Other painters', users, [
    toggle('showPresence', 'Show other painters', 'The painters button on the rail and Q switch this too.'),
    toggle('showPresenceViewports', "Show painters' viewports", 'Where they are looking and what they have drafted.', { depth: 1, when: () => on('showPresence') }),
    toggle('fillPresenceViewports', "Fill painters' viewports", 'Off shows only their edges.', { depth: 2, when: () => on('showPresence') && on('showPresenceViewports') }),
    toggle('showPresenceClaims', 'Show region claims', "Yours and theirs. Your own claim's fill steps aside while the pointer is inside it.", { depth: 1, when: () => on('showPresence') }),
    toggle('showPresenceClaimsOnlyWhilePainting', 'Claims only while painting', "Hide claims until Wplace's paint drawer is open.", { depth: 2, when: () => on('showPresence') && on('showPresenceClaims') }),
  ], { summary: () => (on('showPresence') ? 'On' : 'Off') }),
  page('privacy', 'Privacy and sharing', shield, [
    toggle('sharePresence', 'Share where I am', 'Other painters on the same server see the area you are looking at and the pixels you have drafted, while this tab is open. Nothing is stored.'),
    toggle('reportPaints', 'Report my activity', 'Shares paint activity only in areas covered by server templates, and only with the servers providing those templates.'),
    toggle('shareTiles', 'Share tiles', 'Shares fetched tiles only in areas covered by server templates, and only with the servers providing those templates.'),
  ]),
  page('painting', 'Painting', brush, [
    { t: 'select', key: 'colourNavigationOrder', label: 'Middle-click colour order', hint: 'Visits remaining pixels only inside the template intersecting the viewport centre; nearest is used only in empty space.', options: [['unpainted-first', 'Unpainted, then mismatched'], ['mismatched-first', 'Mismatched, then unpainted']] },
    page('danger', 'Danger zone', warningBox, [
      { t: 'note', text: "These quality-of-life patches don't technically break Wplace's rules, but they use functionality that trips flags in Pawtect, Wplace's anticheat, which are sent with every paint. These flags don't get you banned automatically, especially on a high-trust account with no other evidence of rule-breaking, but Caelestis can't guarantee they won't, so these settings are off by default. With them off, Caelestis trips no Pawtect flags." },
      { t: 'note', text: "Alliance canvases (HQ, avatar and banner) don't check for simulated input, so these features always work there." },
      ...SIMULATED_INPUT_IDS.map((id): Leaf => ({
        t: 'switch', key: `sim:${id}`, label: SIMULATED_INPUT[id].label,
        extra: () => `<small>${dangerHint(id)}</small><small class="flags">Trips: ${SIMULATED_INPUT[id].flags.map((flag) => `<code>${flag}</code>`).join('')}</small>`,
      })),
    ], { danger: true, summary: () => { const n = count(SIMULATED_INPUT_IDS.map((id) => `sim:${id}`)); return n === 0 ? 'All off' : `${n} on` } }),
  ]),
  page('keyboard', 'Keyboard', keyboard, [
    { t: 'note', text: 'Select a key, then press the new one. A key already in use moves to the action you chose.' },
    { t: 'custom', html: () => `<div class="row buttons"><button class="btn btn-sm" data-act="reference" data-fid="reference">Show keyboard reference</button><button class="btn btn-sm" data-act="reset-keys" data-fid="reset-keys" ${customisedKeys().length === 0 ? 'disabled' : ''}>Reset</button></div>` },
    { t: 'group', title: 'Painting', children: [{ t: 'custom', html: () => keyRows('Painting') }] },
    { t: 'group', title: 'Overlay', children: [{ t: 'custom', html: () => keyRows('Overlay') }] },
  ], { summary: () => (customisedKeys().length > 0 ? 'Customised' : '') }),
  page('wplace', 'Wplace', mapIcon, [
    page('accessibility', 'Accessibility', eye, [
      toggle('falseType', 'FalseType font'),
      toggle('cursors', 'Caelestis cursors'),
    ]),
    { t: 'choice', name: 'theme', label: 'Theme', options: [['light', 'Light'], ['dark', 'Dark']], active: () => values.theme as string, pick: (id) => { values.theme = id; applyTheme() } },
    page('performance', 'Performance', speedFast, [
      { t: 'note', text: "Caelestis fixes waste in Wplace's own client. Turn a fix off if Wplace looks or behaves wrong." },
      ...PATCHES.map(([id, label, hint]) => toggle(`patch:${id}`, label, hint)),
      { t: 'select', key: 'markerBudget', label: 'Visible marker limit', hint: 'Approximate GPU target per marker kind across the viewport', options: [4096, 8192, 16384, 32768, 65536, 131072].map((n) => [n, n.toLocaleString('en')] as const) },
    ], { summary: () => `${count(PATCHES.map(([id]) => `patch:${id}`))} of ${PATCHES.length} fixes` }),
  ]),
  page('about', 'About', infoBox, [
    { t: 'custom', html: () => '<div class="row"><span class="row-text"><span>Userscript</span></span><span class="muted">1.16.1</span></div>' },
    { t: 'group', title: 'Extension', children: [
      { t: 'note', text: 'The extension is installed too. Move your servers and settings between the two.' },
      { t: 'custom', html: () => '<div class="row buttons"><button class="btn btn-sm" data-act="toast" data-msg="Imported from the extension">Import from extension</button><button class="btn btn-sm" data-act="toast" data-msg="Sent to the extension">Send to extension</button></div>' },
    ] },
    page('diagnostics', 'Diagnostics', bug, [
      toggle('debugLogging', 'Debug logging', 'Verbose console output for bug reports'),
      toggle('performanceProfiling', 'Performance profiling', 'Measures Caelestis CPU, GPU and known buffers. Profiling adds a small overhead.'),
      { t: 'custom', html: profile },
    ]),
  ], { summary: () => '1.16.1' }),
])

const appearanceNow = () => values as unknown as typeof DEFAULT_APPEARANCE
const pixelPreset = () => pixelStylePresetOf(appearanceNow())
const colourPreset = () => activeColourPreset(hidden, OWNED)
const markOn = () => on('markMismatch')

const APPEARANCE: Page = page('appearance', 'Appearance', grid, [
  { t: 'group', title: 'World defaults', children: [
    page('pixels', 'Pixels', grid, [
      { t: 'choice', name: 'pixel-style', label: 'Pixel style', options: PIXEL_STYLE_PRESETS.map((p) => [p.id, p.label] as const), active: pixelPreset, pick: (id) => Object.assign(values, pixelStylePresetPatch(PIXEL_STYLE_PRESETS.find((p) => p.id === id)!)) },
      toggle('contrastOutline', 'Contrast outline', 'Visible behind the overlay until Wplace art covers it'),
      ...APPEARANCE_CONTROLS.filter((c) => c.group === 'pixels').map((c) => slider(c.key)),
    ], { summary: () => PIXEL_STYLE_PRESETS.find((p) => p.id === pixelPreset())?.label ?? 'Custom' }),
    page('markers', 'Markers', target, [
      toggle('markMismatch', 'Mark mismatched pixels'),
      slider('markerSize', { depth: 1, when: markOn }),
      slider('markerThickness', { depth: 1, when: markOn }),
      { t: 'colour', key: 'markerColour', label: 'Colour', depth: 1, when: markOn },
      toggle('markUnpainted', 'Include unpainted pixels', undefined, { depth: 1, when: markOn }),
      slider('unpaintedLimit', { depth: 2, when: () => markOn() && on('markUnpainted') }),
      toggle('dimOthers', 'Dim other colours', 'While following the selected colour', { depth: 1, when: markOn }),
      slider('otherOpacity', { depth: 2, when: () => markOn() && on('dimOthers') }),
      { t: 'colour', key: 'otherColour', label: 'Marked in', same: 'markerColour', depth: 2, when: () => markOn() && on('dimOthers') },
      toggle('markSelectedColour', 'Mark selected colour pixels', 'Follows the colour selected in Wplace'),
      slider('selectedMarkerSize', { depth: 1, when: () => on('markSelectedColour') }),
      slider('selectedMarkerThickness', { depth: 1, when: () => on('markSelectedColour') }),
      { t: 'colour', key: 'selectedMarkerColour', label: 'Colour', depth: 1, when: () => on('markSelectedColour') },
    ], { summary: () => [markOn() && 'Mismatched', on('markSelectedColour') && 'Selected'].filter(Boolean).join(' · ') || 'Off' }),
    page('colours', 'Colours', colorsSwatch, [
      { t: 'choice', name: 'colour-preset', label: 'Colour preset', options: COLOUR_PRESETS, active: colourPreset, pick: (id) => { hidden = hiddenForPreset(id as ColourPresetId, OWNED) } },
      toggle('onlySelectedColour', 'Highlight the selected colour'),
      { t: 'custom', html: palette },
    ], { summary: () => COLOUR_PRESETS.find(([id]) => id === colourPreset())?.[1] ?? `${WPLACE_PALETTE.length - hidden.length} of ${WPLACE_PALETTE.length}` }),
  ] },
])

// Index: pages by id with their ancestors, choices by name, and a path label for every value.
const TABS = { settings: SETTINGS, appearance: APPEARANCE } as const
type Tab = keyof typeof TABS
const pages = new Map<string, Page>()
const ancestors = new Map<string, string[]>()
const choices = new Map<string, Extract<Leaf, { t: 'choice' }>>()
const leaves = new Map<string, { leaf: Leaf; where: string }>()
const index = (nodes: Node[], path: Page[]) => {
  for (const node of nodes) {
    if (node.t === 'page') {
      pages.set(node.id, node)
      ancestors.set(node.id, path.slice(1).map((p) => p.id))
      index(node.children, [...path, node])
    } else if (node.t === 'group') index(node.children, path)
    else if (node.t === 'choice') choices.set(node.name, node)
    if ('key' in node) leaves.set(node.key, { leaf: node, where: path.slice(1).map((p) => p.title).join(' › ') })
  }
}
for (const root of Object.values(TABS)) index(root.children, [root])

// ---- Shared leaf drawing ---------------------------------------------------------------------

const rowClass = (leaf: Common) => `row depth-${leaf.depth ?? 0}${leaf.when && !leaf.when() ? ' off' : ''}`
const disabled = (leaf: Common) => (leaf.when && !leaf.when() ? 'disabled' : '')

const leafHtml = (leaf: Leaf): string => {
  switch (leaf.t) {
    case 'switch':
      return `<label class="${rowClass(leaf)}"><span class="row-text"><span>${esc(leaf.label)}</span>${leaf.hint ? `<small>${esc(leaf.hint)}</small>` : ''}${leaf.extra?.() ?? ''}</span>
        <input type="checkbox" class="toggle" data-key="${leaf.key}" ${on(leaf.key) ? 'checked' : ''} ${disabled(leaf)}></label>`
    case 'slider': {
      const value = values[leaf.key] as number
      return `<label class="${rowClass(leaf)} slider-row"><span class="slider-head"><span>${esc(leaf.label)}</span><output>${FORMAT[leaf.format](value)}</output></span>
        <input type="range" min="${leaf.min}" max="${leaf.max}" step="${leaf.step}" value="${value}" data-key="${leaf.key}" ${disabled(leaf)}></label>`
    }
    case 'select':
      return `<label class="${rowClass(leaf)} select-row"><span class="row-text"><span>${esc(leaf.label)}</span>${leaf.hint ? `<small>${esc(leaf.hint)}</small>` : ''}</span>
        <select class="select select-sm" data-key="${leaf.key}" ${disabled(leaf)}>${leaf.options.map(([v, l]) => `<option value="${v}" ${values[leaf.key] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
    case 'choice': {
      const active = leaf.active()
      return `<div class="${rowClass(leaf)} choice-row"><span class="row-text"><span>${esc(leaf.label)}</span></span>
        <div class="seg" role="group" aria-label="${esc(leaf.label)}">${leaf.options.map(([id, label]) => `<button class="btn btn-sm" data-choice="${leaf.name}" data-id="${id}" aria-pressed="${active === id}">${esc(label)}</button>`).join('')}</div></div>`
    }
    case 'colour': {
      const same = leaf.same !== undefined && values[leaf.key] === ''
      const shown = same ? (values[leaf.same!] as string) : (values[leaf.key] as string)
      return `<div class="${rowClass(leaf)}"><span class="row-text"><span>${esc(leaf.label)}</span></span>
        ${leaf.same ? `<button class="btn btn-xs" data-act="same" data-key-same="${leaf.key}" aria-pressed="${same}" ${disabled(leaf)}>Same</button>` : ''}
        <input type="color" class="colour" value="${shown}" data-key="${leaf.key}" aria-label="${esc(leaf.label)}" ${disabled(leaf)}></div>`
    }
    case 'note':
      return `<p class="note">${esc(leaf.text)}</p>`
    case 'custom':
      return leaf.html()
  }
}

/**
 * Lays children out as iOS-style grouped lists: consecutive rows share one list, a group adds a
 * title, and a note sits between lists. `pageHtml` is the one thing the variants draw differently.
 * When `pagesInList` is false a page breaks the list and stands alone, as a nested accordion does.
 */
const childrenHtml = (nodes: Node[], pageHtml: (page: Page) => string, pagesInList: boolean): string => {
  let html = ''
  let list = ''
  const flush = () => { if (list) html += `<div class="list">${list}</div>`; list = '' }
  for (const node of nodes) {
    if (node.t === 'group') { flush(); html += `<h3 class="group-title">${esc(node.title)}</h3>${childrenHtml(node.children, pageHtml, pagesInList)}` }
    else if (node.t === 'note') { flush(); html += leafHtml(node) }
    else if (node.t === 'page' && !pagesInList) { flush(); html += pageHtml(node) }
    else list += node.t === 'page' ? pageHtml(node) : leafHtml(node)
  }
  flush()
  return html
}

const tile = (p: Page) => `<span class="tile${p.danger ? ' danger' : ''}">${svg(p.icon)}</span>`

// ---- View state ------------------------------------------------------------------------------

type Variant = 'pages' | 'accordions'
const VARIANTS: { key: Variant; name: string }[] = [
  { key: 'pages', name: 'Pages (iOS navigation)' },
  { key: 'accordions', name: 'Accordions (expand in place)' },
]
const params = new URLSearchParams(location.search)
let variant: Variant = params.get('variant') === 'accordions' ? 'accordions' : 'pages'
let tab: Tab = params.get('tab') === 'appearance' ? 'appearance' : 'settings'
const paths: Record<Tab, string[]> = { settings: [], appearance: [] }
const open: Record<Tab, Set<string>> = { settings: new Set(), appearance: new Set() }
const lastOpened: Record<Tab, string[]> = { settings: [], appearance: [] }
const scrolls = new Map<string, number>()
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const SLIDE_MS = 320

const body = $('body')
const current = () => paths[tab].length ? pages.get(paths[tab].at(-1)!)! : TABS[tab]

// ---- Variant: pages --------------------------------------------------------------------------

const navRow = (p: Page) =>
  `<button class="nav-row${p.danger ? ' danger' : ''}" data-go="${p.id}">${tile(p)}<span class="nav-label">${esc(p.title)}</span><span class="summary">${esc(p.summary?.() ?? '')}</span>${svg(chevronRight, 'chev')}</button>`
const pageContent = (p: Page) => childrenHtml(p.children, navRow, true)
const navBar = () => {
  const path = paths[tab]
  if (path.length === 0) return ''
  const parent = path.length > 1 ? pages.get(path.at(-2)!)!.title : TABS[tab].title
  const here = current()
  return `<div class="nav-bar"><button class="back" data-back aria-label="Back to ${esc(parent)}">${svg(chevronLeft)}<span>${esc(parent)}</span></button><h2 class="nav-title${here.danger ? ' danger' : ''}">${esc(here.title)}</h2><span></span></div>`
}
const makePage = () => {
  const el = document.createElement('div')
  el.className = 'page pixel-scrollbar-slim'
  el.innerHTML = `<div class="page-content">${pageContent(current())}</div>`
  return el
}
const drawPages = () => {
  body.innerHTML = `<div class="nav-slot">${navBar()}</div><div class="viewport"></div>`
  body.querySelector('.viewport')!.append(makePage())
}
const topPage = () => body.querySelector<HTMLElement>('.viewport > .page:last-child')
const navigate = (to: string[]) => {
  const forward = to.length > paths[tab].length
  const from = paths[tab].join('/')
  const old = topPage()
  if (old) scrolls.set(`${tab}:${from}`, old.scrollTop)
  paths[tab] = to
  body.querySelector('.nav-slot')!.innerHTML = navBar()
  const fresh = makePage()
  const viewport = body.querySelector('.viewport')!
  if (forward || !old) viewport.append(fresh)
  else viewport.insertBefore(fresh, old)
  if (!forward) fresh.scrollTop = scrolls.get(`${tab}:${to.join('/')}`) ?? 0
  if (old) {
    if (reduced) old.remove()
    else {
      const timing = { duration: SLIDE_MS, easing: EASE }
      if (forward) {
        fresh.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], timing)
        old.animate([{ transform: 'none', filter: 'none' }, { transform: 'translateX(-30%)', filter: 'brightness(0.85)' }], timing).finished.then(() => old.remove())
      } else {
        // The page underneath comes back from where it was left; the top one slides away.
        fresh.animate([{ transform: 'translateX(-30%)', filter: 'brightness(0.85)' }, { transform: 'none', filter: 'none' }], timing)
        old.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], timing).finished.then(() => old.remove())
      }
    }
  }
  const focusTarget = forward
    ? body.querySelector<HTMLElement>('[data-back]')
    : fresh.querySelector<HTMLElement>(`[data-go="${from.split('/').at(-1)}"]`)
  focusTarget?.focus({ preventScroll: true })
  renderReadout()
}

// ---- Variant: accordions ---------------------------------------------------------------------

const accordion = (p: Page, level: number): string => {
  const expanded = open[tab].has(p.id)
  return `<section class="acc level-${level}${p.danger ? ' danger' : ''}">
    <button class="acc-head" data-toggle="${p.id}" aria-expanded="${expanded}" style="--level:${level}">${tile(p)}<span class="nav-label">${esc(p.title)}</span><span class="summary">${esc(p.summary?.() ?? '')}</span>${svg(chevronDown, 'caret')}</button>
    ${expanded ? `<div class="acc-body" data-acc-body="${p.id}">${childrenHtml(p.children, (child) => accordion(child, level + 1), false)}</div>` : ''}
  </section>`
}
const accordionContent = () => childrenHtml(TABS[tab].children, (p) => accordion(p, 0), false)
const drawAccordions = () => {
  body.innerHTML = `<div class="acc-scroll pixel-scrollbar-slim"><div class="acc-content">${accordionContent()}</div></div>`
}
const toggleSection = (id: string) => {
  const head = body.querySelector<HTMLElement>(`[data-toggle="${id}"]`)!
  if (open[tab].has(id)) {
    const finish = () => {
      open[tab].delete(id)
      lastOpened[tab] = ancestors.get(id)!
      refresh()
      body.querySelector<HTMLElement>(`[data-toggle="${id}"]`)?.focus({ preventScroll: true })
    }
    const el = body.querySelector<HTMLElement>(`[data-acc-body="${id}"]`)
    if (reduced || !el) return finish()
    head.setAttribute('aria-expanded', 'false')
    el.animate([{ height: `${el.offsetHeight}px`, opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 220, easing: EASE }).finished.then(finish)
    return
  }
  open[tab].add(id)
  lastOpened[tab] = [...ancestors.get(id)!, id]
  refresh()
  const el = body.querySelector<HTMLElement>(`[data-acc-body="${id}"]`)!
  const newHead = body.querySelector<HTMLElement>(`[data-toggle="${id}"]`)!
  newHead.focus({ preventScroll: true })
  if (!reduced) el.animate([{ height: '0px', opacity: 0 }, { height: `${el.offsetHeight}px`, opacity: 1 }], { duration: 280, easing: EASE })
  // A long section opening near the bottom brings its head up, so its rows are in view.
  const scroller = body.querySelector<HTMLElement>('.acc-scroll')!
  const room = scroller.getBoundingClientRect().bottom - newHead.getBoundingClientRect().bottom
  if (room < Math.min(el.offsetHeight, scroller.clientHeight / 2)) {
    const top = newHead.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8
    scroller.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' })
  }
}

// ---- Drawing and refreshing ------------------------------------------------------------------

const draw = () => {
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((el) => el.setAttribute('aria-selected', String(el.dataset.tab === tab)))
  body.dataset.variant = variant
  if (variant === 'pages') drawPages()
  else drawAccordions()
  renderReadout()
}

const FOCUS_ATTRS = ['data-key', 'data-go', 'data-toggle', 'data-fid', 'data-record', 'data-swatch', 'data-key-same'] as const
/** Redraws the visible content in place, keeping scroll position and focus. */
const refresh = () => {
  const active = document.activeElement as HTMLElement | null
  let selector: string | null = null
  if (active && panel.contains(active)) {
    const attr = FOCUS_ATTRS.find((a) => active.hasAttribute(a))
    if (attr) selector = `[${attr}="${CSS.escape(active.getAttribute(attr)!)}"]`
    else if (active.dataset.choice) selector = `[data-choice="${active.dataset.choice}"][data-id="${active.dataset.id}"]`
  }
  if (variant === 'pages') {
    body.querySelector('.nav-slot')!.innerHTML = navBar()
    topPage()!.querySelector('.page-content')!.innerHTML = pageContent(current())
  } else body.querySelector('.acc-content')!.innerHTML = accordionContent()
  if (selector) body.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
  renderReadout()
}

const applyTheme = () => document.documentElement.setAttribute('data-theme', values.theme === 'dark' ? 'dark' : 'custom-winter')

// ---- Events ----------------------------------------------------------------------------------

const panel = $('panel')
const readValue = (el: HTMLInputElement | HTMLSelectElement): Value => {
  const key = el.dataset.key!
  if (el instanceof HTMLInputElement && el.type === 'checkbox') return el.checked
  if (typeof DEFAULTS[key] === 'number') return Number(el.value)
  return el.value
}
panel.addEventListener('input', (event) => {
  const el = event.target as HTMLInputElement
  if (!el.dataset.key || (el.type !== 'range' && el.type !== 'color')) return
  values[el.dataset.key] = readValue(el)
  const leaf = leaves.get(el.dataset.key)?.leaf
  if (leaf?.t === 'slider') el.closest('label')!.querySelector('output')!.textContent = FORMAT[leaf.format](values[el.dataset.key] as number)
  renderReadout()
})
panel.addEventListener('change', (event) => {
  const el = event.target as HTMLInputElement | HTMLSelectElement
  if (!el.dataset.key) return
  values[el.dataset.key] = readValue(el)
  refresh()
})

const toast = (message: string) => {
  const el = $('toast')
  el.textContent = message
  el.classList.add('show')
  clearTimeout(Number(el.dataset.timer))
  el.dataset.timer = String(setTimeout(() => el.classList.remove('show'), 1800))
}

const ACTIONS: Record<string, (el: HTMLElement) => void> = {
  toast: (el) => toast(el.dataset.msg!),
  revoke: (el) => {
    const i = tokens.findIndex((t) => t.id === Number(el.dataset.token))
    removedTokens.push(tokens[i]!.label)
    tokens.splice(i, 1)
    refresh()
  },
  'create-token': () => {
    const label = $<HTMLInputElement>('new-token-label').value.trim()
    if (!label) return toast('Name the token first')
    const scope = $<HTMLSelectElement>('new-token-scope').value as AccessToken['scope']
    tokens.push({ id: nextToken++, label, scope, created: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) })
    createdTokens.push(`${label} (${scope})`)
    refresh()
    toast('Token created. It shows once.')
  },
  'reset-keys': () => {
    for (const id of SHORTCUT_IDS) bindings[id] = defaultBindings(id)
    refresh()
  },
  reference: () => {
    $('reference-body').innerHTML = (['Painting', 'Overlay'] as const).map((category) => `<h3 class="group-title">${category}</h3><div class="list">${
      SHORTCUT_IDS.filter((id) => SHORTCUTS[id].category === category).map((id) => `<div class="row"><span class="row-text"><span>${esc(SHORTCUTS[id].label)}</span></span>${bindings[id].map((b) => `<kbd class="kbd kbd-sm">${esc(keyBindingLabel(b, platform))}</kbd>`).join(' ')}</div>`).join('')
    }</div>`).join('')
    $<HTMLDialogElement>('reference').showModal()
  },
  same: (el) => {
    const key = el.dataset.keySame!
    const leaf = leaves.get(key)!.leaf as Extract<Leaf, { t: 'colour' }>
    values[key] = values[key] === '' ? (values[leaf.same!] as string) : ''
    refresh()
  },
}

panel.addEventListener('click', (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>('[data-go],[data-back],[data-toggle],[data-choice],[data-act],[data-swatch],[data-record],[data-tab]')
  if (!el || (el as HTMLButtonElement).disabled) return
  if (el.dataset.tab) { tab = el.dataset.tab as Tab; syncUrl(); draw(); return }
  if (el.dataset.go) return navigate([...paths[tab], el.dataset.go])
  if (el.hasAttribute('data-back')) return navigate(paths[tab].slice(0, -1))
  if (el.dataset.toggle) return toggleSection(el.dataset.toggle)
  if (el.dataset.choice) { choices.get(el.dataset.choice)!.pick(el.dataset.id!); return refresh() }
  if (el.dataset.swatch) {
    const i = Number(el.dataset.swatch)
    hidden = hidden.includes(i) ? hidden.filter((each) => each !== i) : [...hidden, i]
    return refresh()
  }
  if (el.dataset.record) { recording = el.dataset.record as ShortcutId; return refresh() }
  if (el.dataset.act) ACTIONS[el.dataset.act]!(el)
})
panel.addEventListener('focusout', (event) => {
  if (recording && (event.target as HTMLElement).dataset.record === recording && !panel.contains(event.relatedTarget as Node)) {
    recording = null
    refresh()
  }
})

const recordKey = (event: KeyboardEvent) => {
  event.preventDefault()
  event.stopPropagation()
  if (event.repeat) return
  const id = recording!
  if (event.key === 'Escape' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) { recording = null; return refresh() }
  const binding = keyBindingFromStroke(event, platform)
  if (binding === null) return
  const label = keyBindingLabel(binding, platform)
  // A key already in use moves to the action you chose.
  for (const other of SHORTCUT_IDS) bindings[other] = bindings[other].filter((b) => keyBindingLabel(b, platform) !== label)
  bindings[id] = [binding]
  recording = null
  refresh()
}

// ---- Prototype chrome: switcher, readout, map ------------------------------------------------

const syncUrl = () => {
  const url = new URL(location.href)
  url.searchParams.set('variant', variant)
  if (tab === 'settings') url.searchParams.delete('tab')
  else url.searchParams.set('tab', tab)
  history.replaceState(null, '', url)
}
const setVariant = (next: Variant) => {
  if (next === variant) return
  // Keep your place: the page you are on opens as accordions, the last opened section becomes the page.
  for (const t of Object.keys(TABS) as Tab[]) {
    if (next === 'accordions') {
      for (const id of paths[t]) open[t].add(id)
      lastOpened[t] = [...paths[t]]
    } else paths[t] = lastOpened[t].filter((id) => open[t].has(id))
  }
  variant = next
  $('variant-label').textContent = VARIANTS.find((v) => v.key === variant)!.name
  syncUrl()
  draw()
  const here = lastOpened[tab].at(-1)
  if (variant === 'accordions' && here) body.querySelector(`[data-toggle="${here}"]`)?.scrollIntoView({ block: 'start' })
}
const cycle = (step: number) => {
  const i = VARIANTS.findIndex((v) => v.key === variant)
  setVariant(VARIANTS[(i + step + VARIANTS.length) % VARIANTS.length]!.key)
}
$('prev').addEventListener('click', () => cycle(-1))
$('next').addEventListener('click', () => cycle(1))
$('variant-label').textContent = VARIANTS.find((v) => v.key === variant)!.name
document.addEventListener('keydown', (event) => {
  if (recording) return recordKey(event)
  const t = event.target as HTMLElement
  if (t.closest('input, textarea, select, [contenteditable]')) return
  if (event.key === 'ArrowLeft') cycle(-1)
  if (event.key === 'ArrowRight') cycle(1)
}, true)

const show = (value: Value, key: string) => {
  const leaf = leaves.get(key)?.leaf
  if (leaf?.t === 'slider') return FORMAT[leaf.format](value as number)
  if (leaf?.t === 'select') return leaf.options.find(([v]) => v === value)?.[1] ?? String(value)
  if (typeof value === 'boolean') return value ? 'on' : 'off'
  return value === '' ? 'same' : String(value)
}
const renderReadout = () => {
  const lines = Object.keys(DEFAULTS)
    .filter((key) => values[key] !== DEFAULTS[key])
    .map((key) => {
      const found = leaves.get(key)
      const label = found ? `${found.where} › ${'label' in found.leaf ? found.leaf.label : key}` : key
      return `${label}: ${show(DEFAULTS[key]!, key)} → ${show(values[key]!, key)}`
    })
  if (hidden.length) lines.push(`Appearance › Colours: ${hidden.length} hidden`)
  for (const id of customisedKeys()) lines.push(`Keyboard › ${SHORTCUTS[id].label}: ${bindingText(id) || 'not set'}`)
  for (const label of createdTokens) lines.push(`Access tokens: created ${label}`)
  for (const label of removedTokens) lines.push(`Access tokens: deleted ${label}`)
  const where = variant === 'pages'
    ? [TABS[tab].title, ...paths[tab].map((id) => pages.get(id)!.title)].join(' › ')
    : `${TABS[tab].title}, open: ${[...open[tab]].map((id) => pages.get(id)!.title).join(', ') || 'none'}`
  $('readout').textContent = `${variant} · ${where}\n${lines.length ? lines.join('\n') : 'No changes yet.'}`
}
$('toggle-readout').addEventListener('click', () => { $('readout').hidden = !$('readout').hidden })
if (innerWidth < 720) $('readout').hidden = true

const tiles = (window as unknown as { TILES: Record<string, string> }).TILES
const keys = Object.keys(tiles).map((key) => key.split('-').map(Number) as [number, number])
const [x0, x1] = [Math.min(...keys.map(([x]) => x)), Math.max(...keys.map(([x]) => x))]
const [y0, y1] = [Math.min(...keys.map(([, y]) => y)), Math.max(...keys.map(([, y]) => y))]
$('map').innerHTML = keys
  .map(([x, y]) => `<img src="${tiles[`${x}-${y}`]}" style="left:calc(50% + ${(x - x0) * 1000 - ((x1 - x0 + 1) * 1000) / 2}px);top:calc(50% + ${(y - y0) * 1000 - ((y1 - y0 + 1) * 1000) / 2}px)" alt="">`)
  .join('')
$('close-icon').innerHTML = svg(close)
$('brand-icon').innerHTML = svg(moon)
$('reference-close').addEventListener('click', () => $<HTMLDialogElement>('reference').close())

applyTheme()
syncUrl()
draw()
