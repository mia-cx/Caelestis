import { DAY_SECONDS, revisionKey, type ScopeHistory } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { type FinishSource, finishEvent } from './finish-events'

const WEEK = 7 * DAY_SECONDS
const start = Date.UTC(2026, 11, 10) / 1_000
const revision = revisionKey(['v1'])

/** 240 of 1,200 pixels correct over one day: 10 px/h, so 96 hours left. */
const steady: ScopeHistory = {
  archive: [],
  observed: [
    { at: start, correct: 0, mismatched: 0, total: 1_200, revision },
    { at: start + DAY_SECONDS, correct: 240, mismatched: 0, total: 1_200, revision },
  ],
  fullArchive: [],
}

const template = (overrides: Partial<FinishSource> = {}): FinishSource => ({
  key: 'server/moon',
  name: 'Moon',
  finished: false,
  finishedAt: null,
  progress: { completed: 240, mismatched: 0, unpainted: 960, known: 1_200, total: 1_200 },
  template: { id: 'moon', version: 'v1' },
  ...overrides,
})

const now = start + DAY_SECONDS
const read = { history: steady, loadedAt: now }

describe('a template on the finish calendar', () => {
  it('sits where its pace reaches the finish', () => {
    expect(finishEvent(template(), read, now, WEEK)).toEqual({
      key: 'server/moon',
      name: 'Moon',
      at: Date.UTC(2026, 11, 15),
      finished: false,
    })
  })

  it('sits on the moment it was marked finished, whatever its pace', () => {
    const finishedAt = Date.UTC(2026, 10, 2, 14, 30)
    expect(finishEvent(template({ finished: true, finishedAt }), undefined, now, WEEK)).toEqual({
      key: 'server/moon',
      name: 'Moon',
      at: finishedAt,
      finished: true,
    })
  })

  it.each([
    ['finished with no recorded time', template({ finished: true }), read],
    ['history not read yet', template(), undefined],
    [
      'every pixel already correct',
      template({
        progress: { completed: 1_200, mismatched: 0, unpainted: 0, known: 1_200, total: 1_200 },
      }),
      read,
    ],
    [
      'no progress over the window',
      template({
        progress: { completed: 0, mismatched: 0, unpainted: 1_200, known: 1_200, total: 1_200 },
      }),
      {
        history: {
          ...steady,
          observed: steady.observed.map((sample) => ({ ...sample, correct: 0 })),
        },
        loadedAt: now,
      },
    ],
  ])('has no date when %s', (_, source, history) => {
    expect(finishEvent(source, history, now, WEEK)).toBeNull()
  })
})
