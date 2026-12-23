import {
  baseLocale,
  extractLocaleFromNavigator,
  type Locale,
  overwriteGetLocale,
} from '@caelestis/i18n/runtime'
import { translatedLocales } from '@caelestis/i18n/translated/museum'

/**
 * The museum renders in English first, prerendered or not, and the browser then switches it to its
 * own language. Message calls read this state, so every message on the page re-renders in place
 * once the language changes, with nothing to reconcile during hydration.
 */
let locale = $state<Locale>(baseLocale)
overwriteGetLocale(() => locale)

/**
 * Show the page in the browser's language. Call once the page has mounted. A language whose
 * catalog is still empty renders English, so the page stays English: declaring that language would
 * mislabel the English text for screen readers.
 */
export const followBrowserLanguage = (): void => {
  const preferred = extractLocaleFromNavigator()
  locale = translatedLocales.find((translated) => translated === preferred) ?? baseLocale
  document.documentElement.lang = locale
}
