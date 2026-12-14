import { currentSurface, onActiveAllianceSurfaceChange } from '../alliance-surface.js'
import { registerDebugEntry } from '../console-api.js'
import { warn } from '../debug.js'
import { registerProfileMemorySource } from '../profile.js'
import { isTemplateVisible, localTemplates } from './catalog.js'
import { installNativeAllianceTemplates } from './native-alliance.js'
import { connectNativeTemplates } from './native-store.js'
import { connectPersonalStore, synchronizePersonalTemplates } from './personal-store.js'
import { installPixelLoaders } from './pixel-loaders.js'
import { templateIndexMemoryBytes } from './residency.js'
import { refreshPersonalTemplates, restoreLocalTemplates } from './restore.js'

let installed = false

/** Start the native personal owner before restoring its derived Caelestis records. */
export const installPersonalTemplates = async (): Promise<void> => {
  if (installed) return
  installed = true
  registerProfileMemorySource('Template pixels', templateIndexMemoryBytes)
  // Restore below admits Local templates; later steps admit server and Wplace copies.
  installPixelLoaders()
  /** Each template's own switch beside the renderer's effective visibility decision. */
  registerDebugEntry('templates', () =>
    localTemplates().map((template) => ({
      id: template.id,
      name: template.name,
      visible: template.visible,
      drawing: isTemplateVisible(template),
      origin: template.origin,
      owner: template.origin === 'wplace' ? template.owner : null,
      folderId: template.origin === 'local' ? template.folderId : null,
      server: template.origin === 'server' ? template.server.url : null,
      serverTemplateId: template.origin === 'server' ? template.serverTemplateId : null,
      opaque: template.opaque,
      /** Where it sits, in world pixels, so a check can go to it. */
      place: [template.originX, template.originY, template.width, template.height],
    })),
  )
  // Establish the durable-row admission barrier synchronously, before server sync can claim its budget.
  const restored = restoreLocalTemplates()
  try {
    await restored
    // Waits for Wplace's map itself: evaluating Wplace's modules any earlier breaks its startup.
    const native = await connectNativeTemplates()
    installNativeAllianceTemplates(native)
    if (native.alliance === undefined) {
      let discovering = false
      let requested = false
      let found = false
      const discover = (): void => {
        if (found || currentSurface().kind === 'world') return
        if (discovering) {
          requested = true
          return
        }
        discovering = true
        requested = false
        void connectNativeTemplates()
          .then((available) => {
            if (available.alliance === undefined) return
            found = true
            installNativeAllianceTemplates(available)
            stop()
            observer?.disconnect()
          })
          .catch((error) => warn('native alliance discovery failed', String(error)))
          .finally(() => {
            discovering = false
            if (requested) discover()
          })
      }
      const stop = onActiveAllianceSurfaceChange(discover)
      const observer =
        typeof PerformanceObserver === 'undefined'
          ? null
          : new PerformanceObserver((list) => {
              if (
                list
                  .getEntriesByType('resource')
                  .some(
                    (entry) =>
                      'initiatorType' in entry &&
                      (entry.initiatorType === 'script' || entry.initiatorType === 'link') &&
                      entry.name.includes('/_app/immutable/') &&
                      entry.name.endsWith('.js'),
                  )
              )
                discover()
            })
      observer?.observe({ type: 'resource', buffered: true })
      discover()
    }
    let queued: ReturnType<typeof setTimeout> | undefined
    let syncing = false
    let changed = false
    const refresh = async (): Promise<void> => {
      queued = undefined
      if (syncing) {
        changed = true
        return
      }
      syncing = true
      try {
        do {
          changed = false
          await synchronizePersonalTemplates()
          await refreshPersonalTemplates()
        } while (changed)
      } catch (error) {
        warn('personal template synchronization failed', String(error))
      } finally {
        syncing = false
      }
    }
    const schedule = (): void => {
      if (queued !== undefined) clearTimeout(queued)
      // Wplace writes metadata after 120 ms and artwork separately. Coalesce those events.
      queued = setTimeout(() => {
        void refresh()
      }, 150)
    }
    connectPersonalStore(native, schedule)
    native.subscribe(schedule)
    window.addEventListener('focus', schedule)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) schedule()
    })
    await synchronizePersonalTemplates()
    await refreshPersonalTemplates()
  } catch (error) {
    warn('native personal templates unavailable; retaining local records', String(error))
    await restoreLocalTemplates()
  }
}
