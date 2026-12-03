import { persistentAtom } from '@nanostores/persistent'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * `stored`, read back over `defaults`, field by field: a field it lacks, such as one added since it
 * was saved, or one of the wrong type takes its default. Arrays are taken whole. A stored `null`
 * is kept, since the site only ever writes one where a field allows it.
 */
export function withDefaults<Value>(defaults: Value, stored: unknown): Value {
  if (isRecord(defaults)) {
    if (!isRecord(stored)) return defaults
    return Object.fromEntries(
      Object.entries(defaults).map(([key, value]) => [key, withDefaults(value, stored[key])]),
    ) as Value
  }
  if (Array.isArray(defaults)) return (Array.isArray(stored) ? stored : defaults) as Value
  if (stored === null) return stored as Value
  return (typeof stored === typeof defaults ? stored : defaults) as Value
}

const decode = (encoded: string): unknown => {
  try {
    return JSON.parse(encoded)
  } catch {
    return null
  }
}

/**
 * A setting kept in localStorage as `caelestis:<key>`, so it survives a reload. What comes back is
 * read over `initial` with {@link withDefaults}.
 */
export const setting = <Value>(key: string, initial: Value) =>
  persistentAtom<Value>(`caelestis:${key}`, initial, {
    encode: JSON.stringify,
    decode: (encoded) => withDefaults(initial, decode(encoded)),
  })

/** A stored setting whose defaults are only known later; read it with {@link withDefaults}. */
export const rawSetting = (key: string) =>
  persistentAtom<unknown>(`caelestis:${key}`, null, { encode: JSON.stringify, decode })
