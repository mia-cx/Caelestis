import * as m from '@caelestis/i18n/messages'
/** The message of a thrown `Error`, or anything else thrown as a string. */
export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * A failed server request, worded for the painter: offline and unreachable get a plain next step
 * (`retry`: try again, or reload tags), anything else keeps the server's own message.
 */
export const networkFailureText = (error: unknown, retry: 'again' | 'tags'): string => {
  if (navigator.onLine === false) return m.network_offline({ retry })
  const message = errorText(error)
  return /failed to fetch|network|timed out/i.test(message)
    ? m.network_unreachable({ retry })
    : message
}
