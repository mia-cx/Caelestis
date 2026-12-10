import { warn } from './debug.js'

/** How to undo something a feature started: a listener, a timer, an element it added. */
export type Stop = () => void

type Added = Parameters<EventTarget['addEventListener']>

/**
 * `target`'s own `addEventListener`, remembering each listener so `stop` removes every one. A
 * feature that adds many listeners adds them through this, so switching it off leaves none.
 */
export const listenerScope = <Target extends EventTarget>(
  target: Target,
): { readonly addEventListener: Target['addEventListener']; readonly stop: Stop } => {
  const added: Added[] = []
  const add = (...args: Added): void => {
    target.addEventListener(...args)
    added.push(args)
  }
  return {
    // The target's own signature, so each listener's event type is inferred from its name.
    addEventListener: add as Target['addEventListener'],
    stop: () => {
      for (const [type, listener, options] of added.splice(0))
        target.removeEventListener(type, listener, options)
    },
  }
}

/** Add `listener` to `listeners`; returns how to take it out again. */
export const addListener = <Listener>(listeners: Listener[], listener: Listener): Stop => {
  listeners.push(listener)
  return () => {
    const index = listeners.indexOf(listener)
    if (index !== -1) listeners.splice(index, 1)
  }
}

/** Run every stop in `stops`, last first. */
export const stopAll =
  (...stops: readonly Stop[]): Stop =>
  () => {
    for (const stop of [...stops].reverse()) stop()
  }

/**
 * Call every listener with `args`. One that throws is warned about (and counted) as `failure`, and
 * the rest still run: many of these run inside page hooks, where one consumer's bug must neither
 * reach Wplace nor stop the consumers after it.
 */
export const notifyListeners = <Args extends unknown[]>(
  listeners: Iterable<(...args: Args) => void>,
  failure: string,
  ...args: Args
): void => {
  for (const listener of listeners) {
    try {
      listener(...args)
    } catch (error) {
      warn(failure, String(error))
    }
  }
}
