/** Edits of one kind closer together than this, like a slider or placement drag, undo as one. */
export const EDIT_BURST_MS = 600
/** Steps kept to undo; the oldest falls off past this. */
export const MAX_HISTORY = 100

/**
 * The template studio's undo and redo over snapshots of whatever an edit changes.
 *
 * A host takes a snapshot before an edit and hands it to `remember` with the edit's kind once the
 * edit is applied. Edits of one kind within `EDIT_BURST_MS` of each other undo as one step, so a
 * slider or a drag on the map is one step however many changes it sends. `travel` swaps the
 * current snapshot for the one undo or redo restores, which the host then applies.
 */
export class EditHistory<Snapshot> {
  #undo: readonly Snapshot[] = []
  #redo: readonly Snapshot[] = []
  #last = { kind: '', at: 0 }
  readonly #same: (left: Snapshot, right: Snapshot) => boolean
  readonly #now: () => number

  /** `same` says whether two snapshots are the same edit; an edit that changed nothing is no step. */
  constructor(same: (left: Snapshot, right: Snapshot) => boolean, now = () => performance.now()) {
    this.#same = same
    this.#now = now
  }

  get canUndo(): boolean {
    return this.#undo.length > 0
  }

  get canRedo(): boolean {
    return this.#redo.length > 0
  }

  /** Remember `before`, the snapshot an edit of `kind` changed into `after`. */
  remember(kind: string, before: Snapshot, after: Snapshot): void {
    if (this.#same(before, after)) return
    const now = this.#now()
    const burst = kind === this.#last.kind && now - this.#last.at < EDIT_BURST_MS
    this.#last = { kind, at: now }
    this.#redo = []
    if (!burst) this.#undo = [...this.#undo, before].slice(-MAX_HISTORY)
  }

  /** Step back, or forward again, from `here`. Returns the snapshot to restore, if there is one. */
  travel(direction: 'undo' | 'redo', here: Snapshot): Snapshot | undefined {
    const snapshot = (direction === 'undo' ? this.#undo : this.#redo).at(-1)
    if (snapshot === undefined) return undefined
    if (direction === 'undo') {
      this.#undo = this.#undo.slice(0, -1)
      this.#redo = [...this.#redo, here]
    } else {
      this.#redo = this.#redo.slice(0, -1)
      this.#undo = [...this.#undo, here]
    }
    // The next edit starts its own step rather than joining the one just undone.
    this.#last = { kind: '', at: 0 }
    return snapshot
  }

  /** Drop every step, as a new image does. */
  forget(): void {
    this.#undo = []
    this.#redo = []
    this.#last = { kind: '', at: 0 }
  }
}
