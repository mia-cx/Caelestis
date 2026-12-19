import {
  baseLocale,
  extractLocaleFromNavigator,
  type Locale,
  overwriteGetLocale,
} from '@caelestis/i18n/runtime'

/**
 * caelest.is prerenders every page in English, and the browser then switches it to its own
 * language. Message calls read this state, so every message on the page re-renders in place once
 * the language changes, with nothing to reconcile during hydration.
 */
let locale = $state<Locale>(baseLocale)
overwriteGetLocale(() => locale)

/** Show the page in the browser's language. Call once the page has hydrated. */
export const followBrowserLanguage = (): void => {
  locale = extractLocaleFromNavigator() ?? baseLocale
  document.documentElement.lang = locale
}
