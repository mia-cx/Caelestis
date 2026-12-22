import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitManifest } from './split.mjs'

test('a project gets only the screenshots, boxes and assets that show its messages', async () => {
  const box = { x: 0, y: 0, width: 10, height: 10 }
  const home = { name: 'museum/home', file: 'home.png', render: { file: 'renders/home.html' } }
  const about = { name: 'museum/about', file: 'about.png' }
  const panel = { name: 'panel', file: 'panel.png', render: { file: 'renders/panel.html' } }
  const manifest = {
    commit: 'abc',
    keys: ['close', 'museum_title', 'panel_title'],
    assets: ['assets/both.css', 'assets/home.png', 'assets/panel.css'],
    screenshots: [
      {
        ...home,
        messages: [
          { key: 'close', ...box },
          { key: 'museum_title', ...box },
        ],
      },
      { ...about, messages: [{ key: 'museum_title', ...box }] },
      { ...panel, messages: [{ key: 'panel_title', ...box }] },
    ],
  }
  const renders = {
    'renders/home.html': '<link href="../assets/both.css"><img src="../assets/home.png">',
    'renders/panel.html': '<link href="../assets/both.css"><link href="../assets/panel.css">',
  }

  assert.deepEqual(
    await splitManifest(manifest, new Set(['museum_title']), async (file) => renders[file]),
    {
      commit: 'abc',
      keys: ['close', 'museum_title', 'panel_title'],
      assets: ['assets/both.css', 'assets/home.png'],
      screenshots: [
        { ...home, messages: [{ key: 'museum_title', ...box }] },
        { ...about, messages: [{ key: 'museum_title', ...box }] },
      ],
    },
  )
})
