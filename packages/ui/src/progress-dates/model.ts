/** Dates as `yyyy-mm-dd` in UTC, or empty for none. */
export interface ProgressDates {
  readonly start: string
  readonly end: string
}

export interface ProgressDatesModel {
  /** False closes the dialog; it emits `closed` once its exit ends, and the host removes it. */
  readonly open: boolean
  /** The template or folder whose progress the dates bound. */
  readonly name: string
  /** True for a folder, whose dates its templates inherit. */
  readonly folder: boolean
  readonly dates: ProgressDates
  readonly busy: boolean
  readonly error: string | null
}

export type ProgressDatesIntent =
  | { readonly type: 'close' }
  | { readonly type: 'closed' }
  | { readonly type: 'save'; readonly dates: ProgressDates }
