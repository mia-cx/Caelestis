import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { startUserscript } from '../src/main.js'
import { addLocalTemplate } from '../src/templates/template-edits.js'
import { openTemplateStudio } from '../src/ui/template-studio.js'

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
 * Opens a menu with `open`, then chooses each item named in `items` in turn, reopening the menu for
 * each, and snaps what it opened as `prefix/<item>`. Only items that open a surface belong in
 * `items`: the rest act on the template, download a file, or leave the panel.
 */
const walkMenu = async (prefix: string, open: () => Promise<void>, items: readonly string[]) => {
  for (const name of items) {
    await surface(`${prefix}/${name}`, async () => {
      await open()
      const item = menuItems().find((candidate, index) => nameOf(candidate, index) === name)
      if (!item)
        throw new Error(`Not in the menu; it has ${menuItems().map((c, i) => nameOf(c, i))}`)
      await caelestisContext.click(item)
      await wait(300)
      await snap(`${prefix}/${name}`)
    })
    // Close whatever the item opened, and the menu if it stayed.
    for (let presses = 0; presses < 3; presses++) await caelestisContext.press('Escape')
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

const runContextSurfaces = async () => {
  startUserscript()
  await wait(1500)
  await snap('rails')
  await surface('templates', async () => {
    await addLocalTemplate(template('context-sunrise', 'Sunrise', 40, 24))
    await addLocalTemplate(template('context-lighthouse', 'Lighthouse', 16, 48))
  })
  await surface('panel', async () => {
    await click('rail_panel_button')
    await snap('panel')
  })
  await surface('tree-menu', async () => {
    const [row] = deepAll('[role="treeitem"]').filter((item) =>
      item.textContent?.includes('Sunrise'),
    )
    if (!row) throw new Error('No template row')
    await caelestisContext.click(row, 'right')
    await snap('tree/menu')
    await caelestisContext.press('Escape')
    await walkMenu('tree/menu', () => caelestisContext.click(row, 'right'), [
      'menu_move',
      'menu_copy_to_server',
      'menu_update_area',
      'menu_edit_tags',
      'menu_delete',
      // Last: the inline name field it opens keeps the menu from opening again.
      'menu_rename',
    ])
    const [folder] = deepAll('[role="treeitem"]').filter((item) =>
      caelestisContext.keysIn(item).includes('tree_local_root'),
    )
    if (folder)
      await walkMenu('tree/folder-menu', () => caelestisContext.click(folder, 'right'), [
        'menu_new_folder',
        'tags_manage',
      ])
  })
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
  await surface('progress', async () => {
    await click('tree_view_progress')
    await snap('tree/progress')
    await click('tree_progress_close')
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
