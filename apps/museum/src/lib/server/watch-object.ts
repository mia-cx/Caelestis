import { DurableObject } from 'cloudflare:workers'
import type { Report, Tiles, WatchInput } from '../admin/watches.ts'
import { WatchStore } from './watch-store.ts'

/**
 * The one place the watches live. A Durable Object rather than D1 or KV: the deploy creates it,
 * so there is no database to make, name or migrate per environment, and it handles one request
 * at a time, so the recorder's next poll always sees the last change.
 */
export class Watches extends DurableObject {
  readonly #store = new WatchStore(this.ctx.storage)

  board() {
    return this.#store.board()
  }
  create(input: WatchInput) {
    return this.#store.create(input)
  }
  edit(id: string, input: WatchInput) {
    return this.#store.edit(id, input)
  }
  end(id: string) {
    return this.#store.end(id)
  }
  check(tiles: Tiles) {
    return this.#store.check(tiles)
  }
  report(report: Report) {
    return this.#store.report(report)
  }
}
