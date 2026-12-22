import { AsyncLocalStorage } from 'node:async_hooks'
import {
  baseLocale,
  extractLocaleFromRequest,
  type Locale,
  overwriteServerAsyncLocalStorage,
} from '@caelestis/i18n/runtime'
import { translatedLocales } from '@caelestis/i18n/translated/dashboard'

/**
 * The dashboard speaks the browser's language. A server render reads it from the request's
 * `Accept-Language`, which the browser builds from the `navigator.languages` the client then reads,
 * so hydration keeps the same text. Each request keeps its own locale, since one isolate renders
 * many requests at once.
 */
const requests = new AsyncLocalStorage<{ locale?: Locale }>()
overwriteServerAsyncLocalStorage(requests)

/**
 * Run `render` with every message in `request`'s language, which it also receives. A language
 * whose catalog is still empty renders English, so it gets English: declaring it would mislabel the
 * English text for screen readers.
 */
export const inRequestLocale = <T>(request: Request, render: (locale: Locale) => T): T => {
  const preferred = extractLocaleFromRequest(request)
  const locale = translatedLocales.includes(preferred) ? preferred : baseLocale
  return requests.run({ locale }, () => render(locale))
}
