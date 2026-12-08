/**
 * The opacity the studio's preview draws the draft at, as a share. It reaches as low as a template
 * marker's opacity does, and starts full so every colour reads clearly.
 */
export const PREVIEW_OPACITY = { min: 0.05, max: 1, initial: 1 } as const

/** A stored preview opacity, clamped into range, or the initial one when it is not a number. */
export const parsePreviewOpacity = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(PREVIEW_OPACITY.max, Math.max(PREVIEW_OPACITY.min, value))
    : PREVIEW_OPACITY.initial
