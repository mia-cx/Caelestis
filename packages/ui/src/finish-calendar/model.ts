/** One template on the finish calendar: when it finished, or when its pace reaches the finish. */
export interface FinishEventModel {
  /** Names the template in the `go` intent. */
  readonly key: string
  readonly name: string
  /** The moment, in Unix milliseconds. */
  readonly at: number
  /** It finished at `at`; otherwise `at` is the estimate. */
  readonly finished: boolean
}

/** The finish calendar, opened from its own control. */
export interface FinishCalendarModel {
  readonly open: boolean
  /** What the menu hangs from while open. */
  readonly anchor: Element | null
  readonly events: readonly FinishEventModel[]
  /** Progress history is still being read, so more events may come. */
  readonly loading: boolean
}

export type FinishCalendarIntent =
  /** Fly to the template. */
  | { readonly type: 'go'; readonly key: string }
  /** A press outside the menu, or Escape. */
  | { readonly type: 'close' }
