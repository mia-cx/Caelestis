import { getLocale, type Locale } from '@caelestis/i18n/runtime'
import { expect, it, vi } from 'vitest'

const translated = vi.hoisted(() => ({ translatedLocales: [] as Locale[] }))
vi.mock('@caelestis/i18n/translated/userscript', () => translated)

const startWith = async (locales: Locale[], languages: string[]): Promise<Locale> => {
  translated.translatedLocales = locales
  vi.stubGlobal('navigator', { ...navigator, languages })
  vi.resetModules()
  await import('./locale.js')
  return getLocale()
}

it('passes over a preferred language until its catalog has a message', async () => {
  expect(await startWith(['en'], ['de-DE'])).toBe('en')
  expect(await startWith(['en', 'fr'], ['de-DE', 'fr'])).toBe('fr')
  expect(await startWith(['en', 'de'], ['de-DE'])).toBe('de')
})

it('passes over an untranslated language chosen in Wplace', async () => {
  localStorage.setItem('PARAGLIDE_LOCALE', 'jp')
  expect(await startWith(['en'], ['fr'])).toBe('en')
  expect(await startWith(['en', 'ja'], ['fr'])).toBe('ja')
})

it('speaks Dutch, which Wplace lacks, until the painter chooses a language in Wplace', async () => {
  localStorage.removeItem('PARAGLIDE_LOCALE')
  expect(await startWith(['en', 'nl'], ['nl-NL', 'en'])).toBe('nl')
  localStorage.setItem('PARAGLIDE_LOCALE', 'en')
  expect(await startWith(['en', 'nl'], ['nl-NL', 'en'])).toBe('en')
})
