import { expect, it } from 'vitest'
import { EVENTS, eventsAt } from './events.ts'

it('shows an event from its start until just before its end', () => {
  for (const event of EVENTS) {
    expect(eventsAt(event.start - 1)).not.toContain(event)
    expect(eventsAt(event.start)).toContain(event)
    expect(eventsAt(event.end - 1)).toContain(event)
    expect(eventsAt(event.end)).not.toContain(event)
  }
})
