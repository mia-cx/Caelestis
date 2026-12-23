import { getLocale, type Locale } from '@caelestis/i18n/runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { followBrowserLanguage } from './locale.svelte.js'

const translated = vi.hoisted(() => ({ translatedLocales: [] as Locale[] }))
vi.mock('@caelestis/i18n/translated/website', () => translated)
afterEach(() => vi.unstubAllGlobals())

const followIn = (locales: Locale[], languages: string[]) => {
  translated.translatedLocales = locales
  vi.stubGlobal('navigator', { languages })
  vi.stubGlobal('document', { documentElement: { lang: 'en' } })
  followBrowserLanguage()
  return { declared: document.documentElement.lang, rendered: getLocale() }
}

it('follows the browser only into a language whose catalog has a message', () => {
  expect(followIn(['en'], ['de-DE'])).toEqual({ declared: 'en', rendered: 'en' })
  expect(followIn(['en', 'de'], ['de-DE'])).toEqual({ declared: 'de', rendered: 'de' })
})
