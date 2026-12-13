import { mount, tick, unmount } from 'svelte'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { TemplateTreeIntent, TemplateTreeModel } from '../src/tree/model.js'
import TemplateTree from '../src/tree/TemplateTree.svelte'

const mounted: object[] = []
// Happy DOM has no top layer; real positioning and popover behavior are browser contracts.
const showPopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value() {} })
})
afterAll(() => {
  if (showPopover !== undefined)
    Object.defineProperty(HTMLElement.prototype, 'showPopover', showPopover)
  else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
})
afterEach(async () => {
  await Promise.all(mounted.splice(0).map((component) => unmount(component)))
  document.body.replaceChildren()
})

describe('template tree keyboard and rename intents', () => {
  it('moves focus, expands a folder, and commits a renamed row through public intents', async () => {
    const intents: TemplateTreeIntent[] = []
    const model = {
      query: '',
      sort: { field: 'custom', direction: 'asc' },
      renamingKey: 'leaf',
      entries: [
        {
          type: 'row',
          key: 'folder',
          name: 'Folder',
          icon: 'folder',
          depth: 0,
          parentKey: null,
          container: true,
          expanded: false,
          visible: true,
        },
        {
          type: 'row',
          key: 'leaf',
          name: 'Old name',
          icon: 'image',
          depth: 1,
          parentKey: 'folder',
          container: false,
          expanded: false,
          visible: true,
          draggable: true,
        },
      ],
    } satisfies TemplateTreeModel
    const target = document.body.appendChild(document.createElement('div'))
    mounted.push(
      mount(TemplateTree, {
        target,
        props: { model, onIntent: (intent: TemplateTreeIntent) => intents.push(intent) },
      }),
    )
    await tick()
    const folder = target.querySelector('[data-caelestis-tree-key="folder"]') as HTMLElement
    folder.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    const rename = target.querySelector('input[aria-label="Rename Old name"]') as HTMLInputElement
    rename.value = 'New name'
    rename.dispatchEvent(new Event('input', { bubbles: true }))
    rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(intents).toEqual([
      { type: 'toggle-expanded', key: 'folder' },
      { type: 'rename', key: 'leaf', name: 'New name' },
    ])
  })

  it('leaves a renamed row’s overlaying actions out of the page, so Tab cannot reach them', async () => {
    const row = (key: string) => ({
      type: 'row' as const,
      key,
      name: key,
      icon: 'image' as const,
      depth: 0,
      parentKey: null,
      container: false,
      expanded: false,
      visible: true,
      progress: { completed: 50, mismatched: 20, unpainted: 30, known: 100, total: 100 },
    })
    const target = document.body.appendChild(document.createElement('div'))
    mounted.push(
      mount(TemplateTree, {
        target,
        props: {
          model: {
            query: '',
            sort: { field: 'custom', direction: 'asc' },
            renamingKey: 'renaming',
            entries: [row('renaming'), row('other')],
          } satisfies TemplateTreeModel,
          onIntent: () => {},
        },
      }),
    )
    await tick()
    const expandButton = (key: string) =>
      target.querySelector(`[data-caelestis-tree-key="${key}"] [data-action="expand-progress"]`)
    expect(target.querySelector('input[aria-label="Rename renaming"]')).not.toBeNull()
    expect(expandButton('renaming')).toBeNull()
    expect(expandButton('other')).not.toBeNull()
  })

  it('offers a drop inside a folder only when both rows allow reparenting', async () => {
    const row = (key: string, container: boolean, canReparent: boolean) => ({
      type: 'row' as const,
      key,
      name: key,
      icon: container ? ('folder' as const) : ('image' as const),
      depth: 0,
      parentKey: null,
      container,
      expanded: false,
      visible: true,
      draggable: true,
      canReparent,
    })
    const dropOnFolder = async (canReparent: boolean): Promise<TemplateTreeIntent | undefined> => {
      const intents: TemplateTreeIntent[] = []
      const model = {
        query: '',
        sort: { field: 'custom', direction: 'asc' },
        entries: [row('folder', true, true), row('art', false, canReparent)],
      } satisfies TemplateTreeModel
      const target = document.body.appendChild(document.createElement('div'))
      mounted.push(
        mount(TemplateTree, {
          target,
          props: { model, onIntent: (intent: TemplateTreeIntent) => intents.push(intent) },
        }),
      )
      await tick()
      const folder = target.querySelector('[data-caelestis-tree-key="folder"]') as HTMLElement
      const art = target.querySelector('[data-caelestis-tree-key="art"]') as HTMLElement
      art.dispatchEvent(new DragEvent('dragstart', { bubbles: true }))
      // Happy DOM lays nothing out, so the pointer reads as the folder row's middle.
      folder.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true }))
      await tick()
      folder.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true }))
      return intents.find((intent) => intent.type === 'drop')
    }
    expect(await dropOnFolder(true)).toMatchObject({ targetKey: 'folder', position: 'inside' })
    expect(await dropOnFolder(false)).toMatchObject({ targetKey: 'folder', position: 'after' })
  })

  it('opens the row menu from its menu button as right-click does, and a menu action’s own menu', async () => {
    const intents: TemplateTreeIntent[] = []
    const model = {
      query: '',
      sort: { field: 'custom', direction: 'asc' },
      entries: [
        {
          type: 'row',
          key: 'folder',
          name: 'Folder',
          icon: 'folder',
          depth: 0,
          parentKey: null,
          container: true,
          expanded: true,
          visible: true,
          contextMenu: true,
          actions: [{ id: 'new', label: 'New template', icon: 'newTemplate', menu: true }],
        },
      ],
    } satisfies TemplateTreeModel
    const target = document.body.appendChild(document.createElement('div'))
    mounted.push(
      mount(TemplateTree, {
        target,
        props: { model, onIntent: (intent: TemplateTreeIntent) => intents.push(intent) },
      }),
    )
    await tick()
    const row = target.querySelector('[data-caelestis-tree-key="folder"]') as HTMLElement
    const button = (label: string) =>
      target.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement
    expect(button('Actions for Folder').getAttribute('aria-haspopup')).toBe('menu')
    expect(button('New template').getAttribute('aria-haspopup')).toBe('menu')

    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    button('Actions for Folder').click()
    button('New template').click()
    // Right-click and the menu button send the one intent the host answers with the row's menu.
    expect(intents.map((intent) => intent.type)).toEqual(Array(3).fill('context-menu'))
    expect(intents.map((intent) => ('key' in intent ? intent.key : undefined))).toEqual(
      Array(3).fill('folder'),
    )
    expect(intents.map((intent) => ('actionId' in intent ? intent.actionId : 'row'))).toEqual([
      'row',
      'row',
      'new',
    ])
  })

  it('moves through context-menu actions by keyboard and emits the chosen action', async () => {
    const intents: TemplateTreeIntent[] = []
    const model = {
      query: '',
      sort: { field: 'custom', direction: 'asc' },
      entries: [
        {
          type: 'row',
          key: 'leaf',
          name: 'Leaf',
          icon: 'image',
          depth: 0,
          parentKey: null,
          container: false,
          expanded: false,
          visible: true,
        },
      ],
      contextMenu: {
        id: 'actions',
        rowKey: 'leaf',
        x: 5,
        y: 5,
        items: [
          { id: 'rename', label: 'Rename', icon: 'rename' },
          { id: 'remove', label: 'Remove', icon: 'trash' },
        ],
      },
    } satisfies TemplateTreeModel
    const target = document.body.appendChild(document.createElement('div'))
    mounted.push(
      mount(TemplateTree, {
        target,
        props: { model, onIntent: (intent: TemplateTreeIntent) => intents.push(intent) },
      }),
    )
    await tick()
    await tick()
    const actions = Array.from(
      target.querySelectorAll('[data-caelestis-context-menu] [role="menuitem"]'),
    ) as HTMLButtonElement[]
    actions[0]!.focus()
    actions[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement).toBe(actions[1])
    actions[1]!.click()
    expect(intents).toEqual([
      { type: 'context-menu-action', menuId: 'actions', actionId: 'remove', returnToCanvas: false },
    ])
  })
})
