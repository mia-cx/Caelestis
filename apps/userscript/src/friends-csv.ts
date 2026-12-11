import { type Friend, formatTags, friendFrom, parseTags } from './friends.js'

/**
 * Friends as Mr. Wplace's Friends book reads and writes them: one CSV row per friend.
 *
 * Mr. Wplace gives each friend one tag, a colour with an optional name. Caelestis's tags are
 * plain names, written together in `tagName` and read back from it; `tagColor` gets one neutral
 * colour so Mr. Wplace keeps the tag. A Mr. Wplace tag with a colour and no name comes in named by
 * its colour.
 *
 * Mr. Wplace splits a file into rows at every line break, even inside quotes, so each friend is
 * written on one line: line breaks in a note become `\n`, and a backslash `\\`, which import turns
 * back.
 */

const HEADER = 'id,name,equippedFlag,allianceId,allianceName,memo,tagColor,tagName'
/** Older Mr. Wplace files end with the date each friend was added, which nothing reads. */
const DATED_HEADER = `${HEADER},addedDate`
const EXPORT_TAG_COLOUR = '#6b7280'

const field = (value: string | number): string => {
  const text = String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

const escapeNote = (note: string): string =>
  note.replaceAll('\\', '\\\\').replace(/\r\n|\r|\n/g, '\\n')

const unescapeNote = (memo: string): string =>
  memo.replace(/\\([\\n])/g, (_, char: string) => (char === 'n' ? '\n' : '\\'))

export const formatFriendsCsv = (friends: readonly Friend[]): string =>
  [
    HEADER,
    ...friends.map((friend) =>
      [
        friend.id,
        friend.name,
        friend.equippedFlag,
        friend.allianceId === 0 ? '' : friend.allianceId,
        friend.allianceName,
        escapeNote(friend.note),
        friend.tags.length === 0 ? '' : EXPORT_TAG_COLOUR,
        formatTags(friend.tags),
      ]
        .map(field)
        .join(','),
    ),
  ].join('\n')

/** Every record in `text`, each a list of fields, with quoted fields unquoted. */
const records = (text: string): string[][] => {
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]
    if (quoted) {
      if (char !== '"') value += char
      else if (text[at + 1] === '"') {
        value += '"'
        at += 1
      } else quoted = false
    } else if (char === '"') quoted = true
    else if (char === ',') {
      row.push(value)
      value = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[at + 1] === '\n') at += 1
      rows.push([...row, value])
      row = []
      value = ''
    } else value += char
  }
  rows.push([...row, value])
  return rows.filter((fields) => fields.some((each) => each.trim() !== ''))
}

const integer = (text: string | undefined): number | null =>
  text === undefined || text.trim() === '' ? null : Number(text)

/**
 * The friends in a Friends book CSV. Rows without a valid id and name are skipped. Throws when
 * the file is not one, naming the header it expects.
 */
export const parseFriendsCsv = (text: string): Friend[] => {
  const [header, ...rows] = records(text.replace(/^﻿/, ''))
  const columns = header?.join(',').trim()
  if (columns !== HEADER && columns !== DATED_HEADER) {
    throw new Error(`This isn't a Friends book CSV. Its first line should be ${HEADER}.`)
  }
  return rows.flatMap(
    ([id, name, equippedFlag, allianceId, allianceName, memo, tagColor = '', tagName = '']) => {
      const friend = friendFrom({
        id: integer(id),
        name,
        note: memo === undefined ? undefined : unescapeNote(memo),
        tags: parseTags(tagName.trim() === '' ? tagColor : tagName),
        allianceId: integer(allianceId),
        allianceName,
        equippedFlag: integer(equippedFlag),
      })
      return friend === null ? [] : [friend]
    },
  )
}
