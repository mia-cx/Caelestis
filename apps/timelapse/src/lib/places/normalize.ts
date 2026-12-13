/** Letters NFKD leaves whole, folded to the Latin letters people type for them. */
const FOLDS: Record<string, string> = {
  æ: 'ae',
  ð: 'd',
  đ: 'd',
  ħ: 'h',
  ı: 'i',
  ł: 'l',
  ø: 'o',
  œ: 'oe',
  ß: 'ss',
  þ: 'th',
}
const FOLDABLE = new RegExp(`[${Object.keys(FOLDS).join('')}]`, 'g')

/**
 * The search key of a name or a typed query: decomposed, without diacritics, lower case, with
 * apostrophes dropped and every other run of punctuation or spaces turned into one space.
 * "Łódź" becomes "lodz", "Stratford-upon-Avon" "stratford upon avon", "N'Djamena" "ndjamena".
 *
 * The index builder and the browser client both call this, so a query matches a name exactly
 * when its key is a prefix of the name's.
 */
export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(FOLDABLE, (letter) => FOLDS[letter] ?? letter)
    .replace(/['’ʻʼ`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}
