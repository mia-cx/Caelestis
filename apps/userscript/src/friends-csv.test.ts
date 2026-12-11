import { describe, expect, it } from 'vitest'
import type { Friend } from './friends.js'
import { formatFriendsCsv, parseFriendsCsv } from './friends-csv.js'

const friend = (overrides: Partial<Friend> & Pick<Friend, 'id' | 'name'>): Friend => ({
  note: '',
  tags: [],
  allianceId: 0,
  allianceName: '',
  equippedFlag: 0,
  ...overrides,
})

describe("Mr. Wplace's Friends book CSV", () => {
  it('writes the columns Mr. Wplace reads, quoting what needs it', () => {
    const csv = formatFriendsCsv([
      friend({ id: 7, name: 'Ada', note: 'says "hi", waves', tags: ['grief', 'sky'] }),
      friend({ id: 8, name: 'Bo', allianceId: 42, allianceName: 'Sky', equippedFlag: 3 }),
    ])

    expect(csv).toBe(
      [
        'id,name,equippedFlag,allianceId,allianceName,memo,tagColor,tagName',
        '7,Ada,0,,,"says ""hi"", waves",#6b7280,"grief, sky"',
        '8,Bo,3,42,Sky,,,',
      ].join('\n'),
    )
  })

  it('reads back everything it wrote, each friend on one line as Mr. Wplace splits them', () => {
    const list = [
      friend({ id: 1, name: 'Ada', note: 'line one\nline "two", end', tags: ['grief', 'café'] }),
      friend({ id: 2, name: 'Bo, the second', allianceId: 42, allianceName: 'Sky "HQ"' }),
      friend({ id: 3, name: '🦊', note: 'saved in C:\\new', equippedFlag: 12 }),
    ]

    const csv = formatFriendsCsv(list)
    expect(csv.split('\n')).toHaveLength(list.length + 1)
    expect(parseFriendsCsv(csv)).toEqual(list)
  })

  it.each([
    {
      reason: 'an older file with dates, Windows line ends and a byte order mark',
      csv: '﻿id,name,equippedFlag,allianceId,allianceName,memo,tagColor,tagName,addedDate\r\n5,Cy,1,9,Moon,nice,#ff0000,friend,2025-11-01\r\n',
      friends: [
        friend({
          id: 5,
          name: 'Cy',
          equippedFlag: 1,
          allianceId: 9,
          allianceName: 'Moon',
          note: 'nice',
          tags: ['friend'],
        }),
      ],
    },
    {
      reason: 'a Mr. Wplace note with backslashes as written',
      csv: 'id,name,equippedFlag,allianceId,allianceName,memo,tagColor,tagName\n4,Bea,0,,,C:\\north \\\\o/,,',
      friends: [friend({ id: 4, name: 'Bea', note: 'C:\\north \\\\o/' })],
    },
    {
      reason: 'a tag with a colour and no name',
      csv: 'id,name,equippedFlag,allianceId,allianceName,memo,tagColor,tagName\n6,Di,0,,,,#00ff00,',
      friends: [friend({ id: 6, name: 'Di', tags: ['#00ff00'] })],
    },
    {
      reason: 'rows without an id or a name, and blank lines',
      csv: 'id,name,equippedFlag,allianceId,allianceName,memo,tagColor,tagName\n,Nobody,0,,,,,\n\n9,,0,,,,,\n10,Ed,0,,,,,',
      friends: [friend({ id: 10, name: 'Ed' })],
    },
  ])('reads $reason', ({ csv, friends }) => {
    expect(parseFriendsCsv(csv)).toEqual(friends)
  })

  it('refuses a file that is not a Friends book', () => {
    expect(() => parseFriendsCsv('name,colour\nAda,red')).toThrow(/first line should be id,name/)
  })
})
