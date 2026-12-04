import {
  DANGEROUS_SETTINGS,
  type SimulatedInputSwitches,
  type SimulatedShortcutPart,
  simulatedInputOn,
  simulatedPartOf,
} from './simulated-input.js'

/**
 * Caelestis keyboard actions and the chords that trigger them.
 *
 * Bindings live here rather than in the userscript because the settings and shortcut-help UI need
 * the same vocabulary: which actions exist, what their default chords are, how a chord is written
 * out, and which physical keys it lights up on a keyboard map.
 *
 * **Two ways to identify a key.** A default binding names a `key` (the character or name the
 * layout reports) so it behaves the way it always has on every layout. A binding the user records
 * carries the physical `code` of the key they pressed and matches by that, so the trigger stays on
 * that key even when a shifted or dead-key layout reports a different character. The recorded
 * `key` is kept only for the label.
 */
export type ShortcutPlatform = 'mac' | 'windows-linux'

export interface KeyBinding {
  /**
   * `KeyboardEvent.key`, with single characters lowercased. Empty when the layout reported no
   * character (a dead key), in which case `code` carries the identity.
   */
  readonly key: string
  /** `KeyboardEvent.code`. Empty on default bindings, which match by `key`. */
  readonly code: string
  /** The platform command key: Cmd on macOS, Ctrl elsewhere. */
  readonly command: boolean
  readonly shift: boolean
  readonly alt: boolean
}

const chord = (
  key: string,
  modifiers: Partial<Omit<KeyBinding, 'key' | 'code'>> = {},
): KeyBinding =>
  Object.freeze({ key, code: '', command: false, shift: false, alt: false, ...modifiers })

const physical = (
  code: string,
  modifiers: Partial<Omit<KeyBinding, 'key' | 'code'>> = {},
): KeyBinding =>
  Object.freeze({ key: '', code, command: false, shift: false, alt: false, ...modifiers })

export type ShortcutCategory = 'Painting' | 'Overlay'

interface ShortcutRow {
  readonly category: ShortcutCategory
  /** How the action is named wherever its key is shown: the reference and the settings. */
  readonly label: string
  readonly defaults: readonly KeyBinding[]
  /** Holding the chord repeats the action. Every other action fires once per press. */
  readonly repeats?: true
  /** The opacity the action sets: the focused overlay's own, or its canvas's default. */
  readonly opacity?: number
}

export interface ShortcutDefinition extends ShortcutRow {
  /**
   * The part of the action that simulates input on Wplace's controls, behind its own switch.
   * Declared by the switch's entry in `SIMULATED_INPUT`.
   */
  readonly simulated?: SimulatedShortcutPart
}

const opacityShortcut = (opacity: number, key: string) =>
  ({
    category: 'Overlay',
    label: `Overlay opacity ${Math.round(opacity * 100)}%`,
    defaults: [chord(key)],
    opacity,
  }) as const

/** Every rebindable action, in the order the key map tries them and the reference lists them. */
const SHORTCUT_TABLE = {
  'cycle-colour-previous': {
    category: 'Painting',
    label: 'Previous unfinished colour',
    defaults: [chord('a')],
  },
  'cycle-colour-next': {
    category: 'Painting',
    label: 'Next unfinished colour',
    defaults: [chord('d')],
  },
  'paint-action': {
    category: 'Painting',
    label: 'Open or commit paint draft',
    defaults: [chord('b')],
  },
  'shade-swap': {
    category: 'Painting',
    label: 'Open or commit shade swap',
    defaults: [chord('b', { shift: true })],
  },
  'cancel-paint': {
    category: 'Painting',
    label: 'Cancel paint draft',
    defaults: [chord('Escape')],
  },
  'fly-to-colour': {
    category: 'Painting',
    label: 'Jump to selected colour',
    defaults: [chord('f')],
  },
  'peek-overlays': {
    category: 'Painting',
    label: 'Hold to peek at the map',
    defaults: [chord('g')],
  },
  'undo-paint': {
    category: 'Painting',
    label: 'Undo drafted pixels (hold)',
    defaults: [chord('z', { command: true })],
    repeats: true,
  },
  'redo-paint': {
    category: 'Painting',
    label: 'Redo drafted pixels (hold)',
    defaults: [chord('z', { command: true, shift: true })],
    repeats: true,
  },
  'toggle-panel': { category: 'Overlay', label: 'Caelestis panel', defaults: [chord('c')] },
  'toggle-theme': { category: 'Overlay', label: 'Light / dark theme', defaults: [chord('n')] },
  'claim-mode': { category: 'Overlay', label: 'Claim mode', defaults: [chord('m')] },
  'toggle-presence': {
    category: 'Overlay',
    label: 'Other painters and claims',
    defaults: [chord('q')],
  },
  'toggle-rings': { category: 'Overlay', label: 'Toggle contrast rings', defaults: [chord('r')] },
  'toggle-colour': { category: 'Overlay', label: 'Selected colour only', defaults: [chord('s')] },
  'toggle-template-menu': {
    category: 'Overlay',
    label: 'Template display menu',
    defaults: [chord('t')],
  },
  'toggle-visibility': {
    category: 'Overlay',
    label: 'Template visibility',
    defaults: [chord('v')],
  },
  'toggle-markers': { category: 'Overlay', label: 'Mismatch markers', defaults: [chord('w')] },
  'toggle-selected-colour-markers': {
    category: 'Overlay',
    label: 'Selected-colour markers',
    defaults: [chord('x')],
  },
  'set-opacity-20': opacityShortcut(0.2, '1'),
  'set-opacity-40': opacityShortcut(0.4, '2'),
  'set-opacity-60': opacityShortcut(0.6, '3'),
  'set-opacity-80': opacityShortcut(0.8, '4'),
  'set-opacity-100': opacityShortcut(1, '5'),
  'show-shortcut-help': {
    category: 'Overlay',
    label: 'Keyboard shortcuts',
    // Physical positions: layouts with dead keys report `key: 'Dead'` for `?` and `` ` `` while the
    // codes still identify the requested keys exactly.
    defaults: [physical('Backquote'), physical('Slash', { shift: true })],
  },
} as const satisfies Record<string, ShortcutRow>

export type ShortcutId = keyof typeof SHORTCUT_TABLE

export const SHORTCUT_IDS = Object.keys(SHORTCUT_TABLE) as readonly ShortcutId[]

export const SHORTCUTS: Readonly<Record<ShortcutId, ShortcutDefinition>> = Object.fromEntries(
  SHORTCUT_IDS.map((id): [ShortcutId, ShortcutDefinition] => {
    const simulated = simulatedPartOf(id)
    return [id, simulated === undefined ? SHORTCUT_TABLE[id] : { ...SHORTCUT_TABLE[id], simulated }]
  }),
) as Record<ShortcutId, ShortcutDefinition>

/** Every chord that triggers an action. Empty means the action has no key. */
export type ShortcutBindings = Readonly<Record<ShortcutId, readonly KeyBinding[]>>

/** Actions the user changed. Absent actions keep their default chords. */
export type ShortcutOverrides = Readonly<Partial<Record<ShortcutId, readonly KeyBinding[]>>>

/**
 * The reference's note for an action whose simulated part is switched off, or nothing while it
 * may run.
 */
export const simulatedShortcutNote = (
  id: ShortcutId,
  switches: SimulatedInputSwitches,
): string | undefined => {
  const simulated = SHORTCUTS[id].simulated
  if (simulated === undefined || simulatedInputOn(switches, simulated.id)) return undefined
  return 'inert' in simulated
    ? `Off under ${DANGEROUS_SETTINGS}`
    : `${simulated.part} is off under ${DANGEROUS_SETTINGS}`
}

/**
 * Marks the settings control that is recording a replacement binding. A keystroke aimed at it is
 * the new chord, so no shortcut may fire from it.
 */
export const KEY_CAPTURE_ATTRIBUTE = 'data-caelestis-key-capture'

/**
 * Text fields, where Space types instead of painting (Wplace's paint hold skips the same ones),
 * and the settings control while it records a chord.
 */
const TEXT_FIELD = `input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [${KEY_CAPTURE_ATTRIBUTE}]`

/**
 * Whether a key event belongs to a text field rather than to shortcuts or painting. Reads the
 * composed path, so a field inside a shadow root still counts after the event is retargeted.
 */
export const typingInTextField = (event: Event): boolean =>
  event.composedPath().some((target) => target instanceof Element && target.matches(TEXT_FIELD))

const MODIFIER_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'FnLock',
  'Hyper',
  'Meta',
  'NumLock',
  'ScrollLock',
  'Shift',
  'Super',
  'Symbol',
  'SymbolLock',
  'OS',
])

const UNKNOWN_KEYS = new Set(['', 'Dead', 'Unidentified', 'Process'])

const normaliseKey = (key: string): string => {
  if (UNKNOWN_KEYS.has(key)) return ''
  return key.length === 1 ? key.toLowerCase() : key
}

export interface KeyStrokeSource {
  readonly key: string
  readonly code: string
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey?: boolean
}

/**
 * Read one keydown as a chord, or nothing when it cannot be one: a bare modifier, or a stroke
 * holding the other platform's command key, which belongs to the browser or Wplace.
 */
export const keyBindingFromStroke = (
  stroke: KeyStrokeSource,
  platform: ShortcutPlatform,
): KeyBinding | null => {
  if (MODIFIER_KEYS.has(stroke.key)) return null
  const command = platform === 'mac' ? stroke.metaKey : stroke.ctrlKey
  const foreignCommand = platform === 'mac' ? stroke.ctrlKey : stroke.metaKey
  if (foreignCommand) return null
  const key = normaliseKey(stroke.key)
  const code = typeof stroke.code === 'string' ? stroke.code : ''
  if (key === '' && code === '') return null
  return { key, code, command, shift: stroke.shiftKey === true, alt: stroke.altKey }
}

const sameModifiers = (a: KeyBinding, b: KeyBinding): boolean =>
  a.command === b.command && a.shift === b.shift && a.alt === b.alt

/** Whether a pressed chord triggers a binding. Recorded bindings match by physical key. */
export const keyBindingMatches = (binding: KeyBinding, pressed: KeyBinding): boolean => {
  if (!sameModifiers(binding, pressed)) return false
  if (binding.code !== '') return binding.code === pressed.code
  return binding.key !== '' && binding.key === pressed.key
}

/** Whether a released key ends a held binding, whatever modifiers are still down. */
export const keyBindingReleasedBy = (
  binding: KeyBinding,
  released: Pick<KeyStrokeSource, 'key' | 'code'>,
): boolean =>
  binding.code !== ''
    ? binding.code === released.code
    : binding.key !== '' && binding.key === normaliseKey(released.key)

/** Whether two bindings would claim the same stroke, so both cannot stay assigned. */
const sameKeyBinding = (a: KeyBinding, b: KeyBinding): boolean =>
  sameModifiers(a, b) && ((a.code !== '' && a.code === b.code) || (a.key !== '' && a.key === b.key))

const MAX_KEY_LENGTH = 32
const CODE_PATTERN = /^[A-Za-z0-9]*$/

/** Accept one stored chord, or nothing when it is not one this version understands. */
const normaliseKeyBinding = (value: unknown): KeyBinding | null => {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as Record<string, unknown>
  const key = typeof candidate.key === 'string' ? normaliseKey(candidate.key) : ''
  const code = typeof candidate.code === 'string' ? candidate.code : ''
  if (key.length > MAX_KEY_LENGTH || code.length > MAX_KEY_LENGTH || !CODE_PATTERN.test(code)) {
    return null
  }
  if (key === '' && code === '') return null
  return {
    key,
    code,
    command: candidate.command === true,
    shift: candidate.shift === true,
    alt: candidate.alt === true,
  }
}

const MAX_BINDINGS_PER_SHORTCUT = 4

/** Accept stored overrides, dropping unknown actions and unreadable chords. */
export const normaliseShortcutOverrides = (value: unknown): ShortcutOverrides => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const stored = value as Record<string, unknown>
  const overrides: Partial<Record<ShortcutId, readonly KeyBinding[]>> = {}
  for (const id of SHORTCUT_IDS) {
    const entry = stored[id]
    if (!Array.isArray(entry)) continue
    const bindings: KeyBinding[] = []
    for (const candidate of entry) {
      const binding = normaliseKeyBinding(candidate)
      if (binding !== null && !bindings.some((other) => sameKeyBinding(other, binding))) {
        bindings.push(binding)
      }
      if (bindings.length >= MAX_BINDINGS_PER_SHORTCUT) break
    }
    overrides[id] = bindings
  }
  return overrides
}

export const resolveShortcutBindings = (overrides: ShortcutOverrides = {}): ShortcutBindings => {
  const resolved = {} as Record<ShortcutId, readonly KeyBinding[]>
  for (const id of SHORTCUT_IDS) resolved[id] = overrides[id] ?? SHORTCUTS[id].defaults
  return resolved
}

/**
 * The action a pressed chord triggers under `bindings`, or nothing.
 *
 * Actions are tried in a fixed order and the first match wins, so a chord can never fire two of
 * them even if stored bindings somehow overlap.
 */
export const shortcutForStroke = (
  bindings: ShortcutBindings,
  pressed: KeyBinding,
  repeat: boolean,
): ShortcutId | null => {
  // A recorded physical key outranks a default character: after a layout change the same physical
  // key can start reporting a default's character, and the user's own choice must keep winning.
  for (const physical of [true, false]) {
    for (const id of SHORTCUT_IDS) {
      const matched = bindings[id].some(
        (binding) => (binding.code !== '') === physical && keyBindingMatches(binding, pressed),
      )
      if (!matched) continue
      // Repeats are intentional for undo and redo: holding the chord walks the history. Every
      // other shortcut remains single-shot.
      if (repeat && SHORTCUTS[id].repeats !== true) return null
      return id
    }
  }
  return null
}

interface ShortcutPlatformSource {
  readonly platform?: string
  readonly userAgent?: string
  readonly userAgentData?: { readonly platform?: string }
}

/** Resolve the keyboard convention without relying on the character produced by a key. */
export const currentShortcutPlatform = (): ShortcutPlatform => {
  if (typeof navigator === 'undefined') return 'windows-linux'
  const source: ShortcutPlatformSource = navigator
  const platform = source.userAgentData?.platform || source.platform || source.userAgent || ''
  return /mac|iphone|ipad|ipod/i.test(platform) ? 'mac' : 'windows-linux'
}

/**
 * Whether two stored chords are the same chord, not merely colliding ones. A recording carries the
 * physical key it was made on; it equals a key-only default only when that physical key is the one
 * the default's character sits on, so a recording made on another layout keeps its identity.
 */
const sameStoredBinding = (a: KeyBinding, b: KeyBinding): boolean =>
  sameModifiers(a, b) &&
  (a.key === b.key || a.key === '' || b.key === '') &&
  mainKeyCode(a) === mainKeyCode(b)

const sameBindingList = (a: readonly KeyBinding[], b: readonly KeyBinding[]): boolean =>
  a.length === b.length &&
  a.every((binding, index) => sameStoredBinding(binding, b[index] as KeyBinding))

/**
 * Give an action one chord, or none. Any other action holding that chord loses it, so a stroke can
 * never fire twice; the caller tells the user which ones were displaced.
 */
export const assignShortcutBinding = (
  overrides: ShortcutOverrides,
  id: ShortcutId,
  binding: KeyBinding | null,
): { readonly overrides: ShortcutOverrides; readonly displaced: readonly ShortcutId[] } => {
  const resolved = resolveShortcutBindings(overrides)
  const next: Partial<Record<ShortcutId, readonly KeyBinding[]>> = { ...overrides }
  const displaced: ShortcutId[] = []
  if (binding !== null) {
    for (const other of SHORTCUT_IDS) {
      if (other === id) continue
      const remaining = resolved[other].filter((candidate) => !sameKeyBinding(candidate, binding))
      if (remaining.length === resolved[other].length) continue
      displaced.push(other)
      if (sameBindingList(remaining, SHORTCUTS[other].defaults)) delete next[other]
      else next[other] = remaining
    }
  }
  const bindings = binding === null ? [] : [binding]
  if (sameBindingList(bindings, SHORTCUTS[id].defaults)) delete next[id]
  else next[id] = bindings
  return { overrides: next, displaced }
}

/** Codes for keys whose reported character has a dedicated physical key on a US layout. */
const CODE_BY_CHARACTER: Readonly<Record<string, string>> = {
  ' ': 'Space',
  '`': 'Backquote',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
}

const CHARACTER_BY_CODE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CODE_BY_CHARACTER).map(([character, code]) => [code, character]),
)

const KEY_LEGENDS: Readonly<Record<string, string>> = {
  ' ': 'Space',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  Backspace: 'Backspace',
  Delete: 'Del',
  Escape: 'Esc',
  Insert: 'Ins',
  PageDown: 'PgDn',
  PageUp: 'PgUp',
}

const legendForCode = (code: string): string => {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^Numpad[0-9]$/.test(code)) return `Num ${code.slice(6)}`
  const character = CHARACTER_BY_CODE[code]
  if (character !== undefined) return KEY_LEGENDS[character] ?? character
  return KEY_LEGENDS[code] ?? code
}

const legendForKey = (key: string): string => {
  if (key.length === 1) return KEY_LEGENDS[key] ?? key.toUpperCase()
  return KEY_LEGENDS[key] ?? key
}

const modifierLegends = (binding: KeyBinding, platform: ShortcutPlatform): string[] => {
  const legends: string[] = []
  if (binding.command) legends.push(platform === 'mac' ? 'Cmd' : 'Ctrl')
  if (binding.alt) legends.push(platform === 'mac' ? 'Opt' : 'Alt')
  if (binding.shift) legends.push('Shift')
  return legends
}

/** Write a chord the way the help and settings show it: `Cmd+Shift+Z`. */
export const keyBindingLabel = (binding: KeyBinding, platform: ShortcutPlatform): string =>
  [
    ...modifierLegends(binding, platform),
    binding.key !== '' ? legendForKey(binding.key) : legendForCode(binding.code),
  ].join('+')

/** Every physical key a chord holds down, for lighting up a keyboard map. */
export const keyBindingCodes = (binding: KeyBinding, platform: ShortcutPlatform): string[] => {
  const codes: string[] = []
  if (binding.command) codes.push(platform === 'mac' ? 'MetaLeft' : 'ControlLeft')
  if (binding.alt) codes.push('AltLeft')
  if (binding.shift) codes.push('ShiftLeft')
  codes.push(mainKeyCode(binding))
  return codes
}

/** The physical key a chord sits on: the recorded code, or the US position of its character. */
function mainKeyCode(binding: KeyBinding): string {
  if (binding.code !== '') return binding.code
  if (/^[a-z]$/.test(binding.key)) return `Key${binding.key.toUpperCase()}`
  if (/^[0-9]$/.test(binding.key)) return `Digit${binding.key}`
  return CODE_BY_CHARACTER[binding.key] ?? binding.key
}

/** Join every chord of an action: `` ` or Shift+/ ``. Empty when the action has no key. */
export const shortcutLabel = (
  bindings: readonly KeyBinding[],
  platform: ShortcutPlatform,
): string => bindings.map((binding) => keyBindingLabel(binding, platform)).join(' or ')
