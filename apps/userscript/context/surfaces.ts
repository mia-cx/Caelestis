import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { startUserscript } from '../src/main.js'
import { connectServer } from '../src/server-connections.js'
import { addLocalTemplate } from '../src/templates/template-edits.js'
import { toggleShortcutHelp } from '../src/ui/shortcut-help.js'
import {
  closeTemplateStudio,
  isTemplateStudioOpen,
  openTemplateStudio,
} from '../src/ui/template-studio.js'

declare global {
  // Installed by the capture build's message module (scripts/context/page.mjs).
  var caelestisContext: {
    snap(name: string, clip?: Element): Promise<void>
    settle(): Promise<void>
    findAll(key: string): HTMLElement[]
    keysIn(element: Element): string[]
    click(element: Element, button?: 'left' | 'right'): Promise<void>
    press(key: string): Promise<void>
  }
}

const values = new Map<string, unknown>()
Object.assign(window, {
  GM_getValue: (key: string, fallback: unknown) => (values.has(key) ? values.get(key) : fallback),
  GM_setValue: (key: string, value: unknown) => values.set(key, value),
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The first element showing message `key`, waiting up to two seconds for it to render. */
const find = async (key: string): Promise<HTMLElement> => {
  const deadline = performance.now() + 2000
  for (;;) {
    const [found] = caelestisContext.findAll(key)
    if (found) return found
    if (performance.now() > deadline) throw new Error(`Nothing shows ${key}`)
    await wait(50)
  }
}

/** Clicks the control showing message `key`. */
const click = async (key: string) => {
  const found = await find(key)
  const control = found.closest<HTMLElement>(
    'button, a, [role="button"], [role="menuitem"], [role="tab"]',
  )
  ;(control ?? found).click()
  await caelestisContext.settle()
}

/** Every element matching `selector`, through shadow roots, that is on screen. */
const deepAll = (selector: string, root: Document | ShadowRoot = document): HTMLElement[] => [
  ...[...root.querySelectorAll<HTMLElement>(selector)].filter((node) => node.checkVisibility()),
  ...[...root.querySelectorAll('*')].flatMap((node) =>
    node.shadowRoot ? deepAll(selector, node.shadowRoot) : [],
  ),
]

/**
 * Opens each page row (`NavRow`) on the panel's current page, snaps it as `prefix/<its label's
 * key>`, follows its own rows `depth` levels further, and goes back.
 */
const crawlPages = async (prefix: string, depth: number): Promise<void> => {
  const count = deepAll('button.nav-row').length
  for (let index = 0; index < count; index++) {
    const row = deepAll('button.nav-row')[index]
    if (!row) return
    const name = `${prefix}/${caelestisContext.keysIn(row)[0] ?? index}`
    await surface(name, async () => {
      row.click()
      await caelestisContext.settle()
      await caelestisContext.snap(name)
      if (depth > 0) await crawlPages(name, depth - 1)
    })
    await click('panel_back_to')
  }
}

/** A name for `element` in a surface's name: the key of the first message it shows. */
const nameOf = (element: Element, fallback: string | number) =>
  caelestisContext.keysIn(element)[0] ?? String(fallback)

/** Selects each unselected tab inside `within` in turn and snaps it as `prefix/<tab>`. */
const snapTabs = async (prefix: string, within: () => Element[]) => {
  const tabs = within().flatMap((root) => [
    ...root.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="false"]'),
  ])
  for (const [index, tab] of tabs.entries()) {
    if (!tab.isConnected) continue
    tab.click()
    await caelestisContext.settle()
    await snap(`${prefix}/${nameOf(tab, index)}`)
  }
}

/** Opens each dropdown inside `within` in turn and snaps its options as `prefix/select-<label>`. */
const snapSelects = async (prefix: string, within: () => Element[]) => {
  const selects = within().flatMap((root) => [
    ...root.querySelectorAll<HTMLSelectElement>('select'),
  ])
  for (const [index, select] of selects.entries()) {
    if (!select.isConnected || !select.checkVisibility()) continue
    const label = select.labels?.[0] ?? select
    await caelestisContext.click(select)
    try {
      await snap(`${prefix}/select-${nameOf(label, index)}`)
    } finally {
      await caelestisContext.press('Escape')
    }
  }
}

/**
 * Shows each option of each dropdown inside `within` in turn, snapping the dropdown's fieldset as
 * `prefix/<option>`: many options describe themselves beside the dropdown only once chosen.
 */
const cycleSelects = async (prefix: string, within: () => Element[]) => {
  const selects = within().flatMap((root) => [
    ...root.querySelectorAll<HTMLSelectElement>('select'),
  ])
  for (const select of selects) {
    if (!select.isConnected || !select.checkVisibility()) continue
    const original = select.value
    for (const [index, option] of [...select.options].entries()) {
      if (option.value === '' || option.value === original) continue
      select.value = option.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await caelestisContext.settle()
      const clip = select.closest('fieldset') ?? select.parentElement ?? undefined
      await caelestisContext.snap(`userscript/${prefix}/${nameOf(option, index)}`, clip)
    }
    select.value = original
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await caelestisContext.settle()
  }
}

/** The items of the open context menu and its open submenu. */
const menuItems = () =>
  deepAll('[data-caelestis-context-menu] button[role^="menuitem"]').filter(
    (item) =>
      item.getAttribute('aria-disabled') !== 'true' && !(item as HTMLButtonElement).disabled,
  )

/**
 * Menu items that open nothing to see: downloads, a file picker, the studio (snapped on its own),
 * and canvas captures that wait on Wplace's map.
 */
const UNSEEN_ITEMS = new Set([
  'menu_export_wplace',
  'menu_export_png',
  'menu_export_zip',
  'menu_back_up',
  'menu_import_template',
  'menu_restore_backup',
  'menu_create_from_image',
  'menu_fly_to',
])

/** Items that end a row's menu walk, in this order; every other item sorts before them. */
const LAST_ITEMS = ['menu_rename', 'menu_delete']

/**
 * Opens a menu with `open`, snaps it as `prefix`, then chooses each of its items in turn, reopening
 * the menu for each, and snaps what the item opened as `prefix/<item>`.
 */
const walkMenu = async (prefix: string, open: () => Promise<void>) => {
  await open()
  await snap(prefix)
  const names = menuItems()
    .map((item, index) => nameOf(item, index))
    .filter((name) => !UNSEEN_ITEMS.has(name))
    // Last: the inline name field Rename opens keeps the menu from opening again, and a deleted
    // row has no menu at all.
    .sort((left, right) => LAST_ITEMS.indexOf(left) - LAST_ITEMS.indexOf(right))
  await caelestisContext.press('Escape')
  for (const name of names) {
    await surface(`${prefix}/${name}`, async () => {
      await open()
      const item = menuItems().find((candidate, index) => nameOf(candidate, index) === name)
      if (!item) throw new Error('The item left the menu')
      await caelestisContext.click(item)
      await wait(300)
      await snap(`${prefix}/${name}`)
    })
    // Close whatever the item opened, and the menu if it stayed.
    for (let presses = 0; presses < 3; presses++) await caelestisContext.press('Escape')
    if (isTemplateStudioOpen()) closeTemplateStudio()
  }
}

/**
 * The tree row named exactly `text`, or the one showing message `key`, waiting up to two seconds
 * for it: the tree remounts its rows after the template studio closes.
 */
const treeRow = async (match: { readonly text?: string; readonly key?: string }) => {
  const deadline = performance.now() + 2000
  for (;;) {
    const row = deepAll('[role="treeitem"]').find((item) =>
      match.key
        ? caelestisContext.keysIn(item).includes(match.key)
        : [...item.querySelectorAll('*')].some(
            (part) => part.children.length === 0 && part.textContent?.trim() === match.text,
          ),
    )
    if (row) return row
    if (performance.now() > deadline)
      throw new Error(`No tree row shows ${match.text ?? match.key}`)
    await wait(50)
  }
}

const snap = (name: string) => caelestisContext.snap(`userscript/${name}`)

/** One surface; a failure is reported and the run moves on to the next. */
const surface = async (name: string, run: () => Promise<void>) => {
  try {
    await run()
  } catch (error) {
    console.error(`[context] ${name}: ${error}`)
  }
}

/** A template of `width`×`height` pixels in a few palette colours, placed near the world's origin. */
const template = (id: string, name: string, width: number, height: number) => ({
  id,
  name,
  source: 'image' as const,
  originX: 1000,
  originY: 1000,
  width,
  height,
  moved: 0,
  opaque: width * height,
  indices: Uint8Array.from({ length: width * height }, (_, index) => 2 + (index % 5)),
})

/** A small PNG for the studio to start from. */
const sampleImage = async (): Promise<Blob> => {
  const canvas = new OffscreenCanvas(48, 32)
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('No 2D canvas')
  const gradient = context.createLinearGradient(0, 0, 48, 32)
  gradient.addColorStop(0, '#e04040')
  gradient.addColorStop(1, '#4060e0')
  context.fillStyle = gradient
  context.fillRect(0, 0, 48, 32)
  return canvas.convertToBlob({ type: 'image/png' })
}

/** The seeded backend the capture driver serves, and its administrator token. */
interface Backend {
  readonly server: string
  readonly token: string
}

const runContextSurfaces = async ({ server, token }: Backend) => {
  startUserscript()
  await wait(1500)
  await snap('rails')
  await surface('server', async () => {
    const outcome = await connectServer(server, token)
    if (outcome.kind !== 'connected') throw new Error(`The backend was ${outcome.kind}`)
    await wait(1500)
  })
  await surface('templates', async () => {
    await addLocalTemplate(template('context-sunrise', 'Sunrise', 40, 24))
    await addLocalTemplate(template('context-lighthouse', 'Lighthouse', 16, 48))
  })
  await surface('panel', async () => {
    await click('rail_panel_button')
    await snap('panel')
  })
  const rows = {
    template: { text: 'Sunrise' },
    local: { key: 'tree_local_root' },
    server: { text: 'Test server' },
    'server-folder': { text: 'Harbour' },
    'server-template': { text: 'Sunrise over the bay' },
  }
  for (const [name, match] of Object.entries(rows))
    await surface(`menu/${name}`, () =>
      walkMenu(`tree/${name}-menu`, async () =>
        caelestisContext.click(await treeRow(match), 'right'),
      ),
    )
  await surface('rails', async () => {
    const rails = deepAll('caelestis-rail-control').flatMap((control) =>
      [...(control.shadowRoot?.querySelectorAll<HTMLElement>('button') ?? [])].filter(
        // The panel has its own surfaces; the archive link leaves the page.
        (button) =>
          !caelestisContext
            .keysIn(button)
            .some((key) => key === 'rail_panel_button' || key === 'layout_open_archive'),
      ),
    )
    for (const [index, button] of rails.entries()) {
      const name = nameOf(button, index)
      await surface(`rail/${name}`, async () => {
        await caelestisContext.click(button)
        await wait(300)
        await snap(`rail/${name}`)
      })
      await caelestisContext.press('Escape')
      // A toggle that stayed on would change the surfaces after it.
      if (button.getAttribute('aria-pressed') === 'true') await caelestisContext.click(button)
    }
  })
  await surface('tree-toolbar', async () => {
    for (const key of ['tree_filter_templates', 'tree_sort_templates']) {
      const [button] = caelestisContext.findAll(key)
      if (!button) continue
      await caelestisContext.click(button)
      await snap(`tree/${key}`)
      await caelestisContext.press('Escape')
    }
  })
  await surface('shortcut-help', async () => {
    toggleShortcutHelp()
    await wait(300)
    await snap('shortcut-help')
    toggleShortcutHelp()
  })
  await surface('progress', async () => {
    // The docked panel has no grid view, and progress lives in the grid's toolbar.
    await click('panel_pop_out')
    await click('tree_view_grid')
    try {
      await click('tree_view_progress')
      await snap('tree/progress')
      await click('tree_progress_close')
    } finally {
      // The settings walk after this expects the tree view in the docked panel.
      await click('tree_view_tree')
      await click('panel_return_to_sidebar')
    }
  })
  await surface('settings', async () => {
    await click('panel_settings')
    await snap('settings')
    await crawlPages('userscript/settings', 2)
    await click('panel_back_to')
  })
  await surface('appearance', async () => {
    await click('panel_appearance')
    await snap('appearance')
    await crawlPages('userscript/appearance', 2)
    await click('panel_back_to')
  })
  await surface('studio', async () => {
    const opened = openTemplateStudio(
      {
        kind: 'create',
        destination: 'Local',
        surface: WORLD_TEMPLATE_SURFACE,
        save: async () => false,
      },
      { image: await sampleImage(), name: 'Sunrise' },
    )
    if (!opened) throw new Error('The studio did not open')
    await wait(1000)
    await snap('studio')
    const studio = () =>
      deepAll('caelestis-template-studio, caelestis-studio-panels').flatMap((host) =>
        host.shadowRoot ? [host.shadowRoot as unknown as Element] : [],
      )
    await click('studio_more_options')
    await snap('studio/more-options')
    await snapSelects('studio', studio)
    await snapTabs('studio', studio)
    await snapSelects('studio/tabs', studio)
    // Every effect, each with its own editor.
    const [add] = caelestisContext.findAll('studio_add_effect')
    if (add instanceof HTMLSelectElement)
      for (const { value } of [...add.options].filter((option) => option.value !== '')) {
        add.value = value
        add.dispatchEvent(new Event('change', { bubbles: true }))
        await caelestisContext.settle()
      }
    await snap('studio/effects')
    await snapSelects('studio/effects', studio)
    await cycleSelects('studio/options', studio)
    for (const key of ['studio_crop', 'studio_panels']) {
      await surface(key, async () => {
        await click(key)
        await snap(`studio/${key}`)
        await caelestisContext.press('Escape')
      })
    }
  })
}

Object.assign(window, { runContextSurfaces })
