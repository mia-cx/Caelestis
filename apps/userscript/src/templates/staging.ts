/**
 * A tab holds a Web Lock for each image it stages for a server upload, until the upload settles.
 * A staged record no open tab holds was left by a tab that closed mid-upload, so another tab can
 * keep it as an ordinary Local template.
 */
const lockName = (id: string): string => `caelestis-staged:${id}`
const releases = new Map<string, () => void>()

const locks = (): LockManager | undefined =>
  typeof navigator === 'undefined' ? undefined : navigator.locks

/** Hold a staged template's lock in this tab. */
export const holdStaging = (id: string): void => {
  const manager = locks()
  if (!manager || releases.has(id)) return
  let release = (): void => {}
  const settled = new Promise<void>((resolve) => {
    release = resolve
  })
  releases.set(id, release)
  void manager.request(lockName(id), () => settled)
}

/** Let go of a staged template's lock, whether it uploaded or was kept in Local. */
export const releaseStaging = (id: string): void => {
  releases.get(id)?.()
  releases.delete(id)
}

/** Whether no open tab holds this staged template. Without Web Locks, assume one does. */
export const isStagingAbandoned = async (id: string): Promise<boolean> => {
  const manager = locks()
  if (!manager) return false
  const { held = [] } = await manager.query()
  return !held.some(({ name }) => name === lockName(id))
}
