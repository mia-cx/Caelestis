import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import type { TemplateTreeIntent, TreeRowModel } from '@caelestis/ui/elements'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  handleTreeActionPresentationIntent,
  treeActionPresentation,
} from '../src/application/tree-presentation.js'
import { createLocalFolder, removeLocalFolder } from '../src/local-folders.js'
import * as catalog from '../src/templates/catalog.js'
import * as edits from '../src/templates/template-edits.js'
import { LOCAL_ROOT_KEY, localFolderKey, localTemplateKey } from '../src/tree-keys.js'
import { templateTreeAdapter } from '../src/ui/tree.js'
import type { TreeCallbacks, TreeTarget } from '../src/ui/tree-context.js'
import { openContextMenu } from '../src/ui/tree-menu.js'

vi.mock('../src/claim-editor.js', () => ({ startCaptureMode: () => false }))
vi.mock('../src/map-view.js', () => ({ repaint: () => {}, viewportCentre: () => null }))

const folders: string[] = []
afterEach(async () => {
  for (const id of folders.splice(0)) removeLocalFolder(id)
  for (const placed of catalog.localTemplates()) await edits.removeLocalTemplate(placed.id)
})

const localTree = async () => {
  const folder = createLocalFolder(null, 'Folder')
  if (folder === null) throw new Error('Folder could not be created')
  folders.push(folder.id)
  const id = `row-buttons-${crypto.randomUUID()}`
  await edits.addLocalTemplate(
    {
      id,
      name: 'Template',
      source: 'wplace',
      originX: 0,
      originY: 0,
      width: 1,
      height: 1,
      indices: new Uint8Array([1]),
      moved: 0,
      opaque: 1,
    },
    undefined,
    true,
  )
  await edits.setTemplateFolder(id, folder.id)
  const onCaptureTemplate = vi.fn<(target: TreeTarget) => void>()
  const callbacks = {
    onContextMenu: (target: TreeTarget, event: MouseEvent) =>
      openContextMenu(target, event, () => {}),
    onCaptureTemplate,
  } as Partial<TreeCallbacks> as TreeCallbacks
  const tree = templateTreeAdapter(callbacks, () => {}, { surface: WORLD_TEMPLATE_SURFACE })
  const row = (key: string): TreeRowModel => {
    const entry = tree.model.entries.find((candidate) => candidate.key === key)
    if (entry?.type !== 'row') throw new Error(`${key} is not listed`)
    return entry
  }
  /** Open a menu the way the panel's tree does, and read its entries. */
  const menu = (intent: Extract<TemplateTreeIntent, { type: 'context-menu' }>) => {
    tree.handle(intent)
    const opened = treeActionPresentation().contextMenu
    if (opened === undefined) throw new Error('No menu opened')
    return opened
  }
  return {
    row,
    menu,
    onCaptureTemplate,
    folderKey: localFolderKey(folder.id),
    templateKey: localTemplateKey(id),
  }
}

const labels = (row: TreeRowModel) => [
  ...(row.navigate === undefined ? [] : [row.navigate.label]),
  ...(row.actions ?? []).map((action) => action.label),
]

describe('template tree row buttons', () => {
  it('shows only the create buttons on containers and Fly to on templates, each beside a menu', async () => {
    const { row, folderKey, templateKey } = await localTree()

    for (const key of [LOCAL_ROOT_KEY, folderKey]) {
      expect(labels(row(key))).toEqual(['New template', 'New folder'])
      expect(row(key).contextMenu).toBe(true)
    }
    expect(labels(row(templateKey))).toEqual(['Fly to'])
    expect(row(templateKey).contextMenu).toBe(true)
  })

  it('keeps every action taken off the row in the row’s menu', async () => {
    const { menu, folderKey, templateKey } = await localTree()
    const offered = (key: string) =>
      menu({ type: 'context-menu', key, x: 0, y: 0 }).items.map((item) => item.label)

    expect(offered(LOCAL_ROOT_KEY)).toEqual(
      expect.arrayContaining([
        'Manage tags',
        'Capture from canvas',
        'Snapshot from canvas',
        'Back up',
      ]),
    )
    expect(offered(folderKey)).toEqual(
      expect.arrayContaining(['Edit tags', 'Capture from canvas', 'Snapshot from canvas']),
    )
    expect(offered(templateKey)).toEqual(
      expect.arrayContaining(['Fly to', 'Edit tags', 'Copy to a server', 'Export .wplace']),
    )
  })

  it('opens New template as a menu of Import template and Capture from canvas', async () => {
    const { row, menu, onCaptureTemplate, folderKey } = await localTree()
    const newTemplate = row(folderKey).actions?.find((action) => action.label === 'New template')
    if (newTemplate === undefined) throw new Error('New template is not offered')
    expect(newTemplate.menu).toBe(true)

    const opened = menu({
      type: 'context-menu',
      key: folderKey,
      x: 0,
      y: 0,
      actionId: newTemplate.id,
    })
    expect(opened.items.map((item) => item.label)).toEqual([
      'Import template',
      'Capture from canvas',
    ])
    const capture = opened.items[1]
    if (capture === undefined) throw new Error('Capture from canvas is not offered')
    handleTreeActionPresentationIntent({
      type: 'context-menu-action',
      menuId: opened.id,
      actionId: capture.id,
      returnToCanvas: capture.returnToCanvas === true,
    })
    expect(onCaptureTemplate).toHaveBeenCalledWith(expect.objectContaining({ key: folderKey }))
  })
})
