import { type Locale, overwriteGetLocale } from '@caelestis/i18n/runtime'
import { translatedLocales } from '@caelestis/i18n/translated/userscript'

/**
 * Caelestis speaks the language Wplace is showing.
 *
 * Wplace picks its locale once per page load, the way this module repeats it: the painter's choice
 * in `PARAGLIDE_LOCALE`, then the first of `navigator.languages` it ships, by full tag and then by
 * language, then English. Choosing a language in Wplace stores it and reloads the page, so reading it
 * once at startup follows every switch. Wplace writes Japanese and Chinese as `jp` and `ch`; the
 * catalog uses the BCP 47 codes.
 *
 * Caelestis also speaks Dutch, which Wplace doesn't. A painter whose browser prefers Dutch gets it
 * beside Wplace's English, until they choose a language in Wplace.
 *
 * A language counts only once its catalog holds a message. An empty catalog renders English, so
 * choosing it would only mislabel the English text; the walk moves on to the next preference.
 *
 * Each bundle entry imports this module first, so the locale is set before any module reads a message.
 */
const LOCALES: Readonly<Record<string, Locale>> = {
  en: 'en',
  pt: 'pt',
  ch: 'zh',
  de: 'de',
  es: 'es',
  fr: 'fr',
  it: 'it',
  jp: 'ja',
  nl: 'nl',
  pl: 'pl',
  ru: 'ru',
  uk: 'uk',
  vi: 'vi',
}

const translated = (code: string | null | undefined): Locale | undefined =>
  code != null && Object.hasOwn(LOCALES, code)
    ? translatedLocales.find((locale) => locale === LOCALES[code])
    : undefined

const storedLocale = (): Locale | undefined => {
  try {
    return translated(localStorage.getItem('PARAGLIDE_LOCALE'))
  } catch {
    return undefined
  }
}

const browserLocale = (): Locale | undefined => {
  for (const language of navigator.languages ?? []) {
    const tag = language.toLowerCase()
    const locale = translated(tag) ?? translated(tag.split('-')[0])
    if (locale !== undefined) return locale
  }
  return undefined
}

const locale = storedLocale() ?? browserLocale() ?? 'en'

overwriteGetLocale(() => locale)
