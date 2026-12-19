import * as m from '@caelestis/i18n/messages'
import { currentSurface } from '../alliance-surface.js'
import { templateBusy } from '../application/template-busy.js'
import { updateArtwork } from '../application/update-template-artwork.js'
import { startCaptureMode } from '../claim-editor.js'
import { errorText } from '../error-text.js'
import { isCurrentTemplate, templateById } from '../templates/catalog.js'
import { captureCurrentArtwork, captureTemplateArea } from '../templates/current-artwork.js'
import { templatePixels } from '../templates/residency.js'
import { deepActiveElement } from './focus.js'
import { requestConfirmation, showToast } from './notification-host.js'

const confirming = new Set<string>()

/** Confirm the target change before either menu starts capturing or saving artwork. */
export const requestTemplateArtworkUpdate = (id: string, rerender: () => void): void => {
  if (confirming.has(id) || templateBusy(id, 'updating')) return
  const template = templateById(id)
  if (template === undefined) return
  const trigger = deepActiveElement()
  confirming.add(id)
  void (async () => {
    const confirmed = await requestConfirmation({
      title: m.artwork_update_title({ name: template.name }),
      body: m.artwork_update_body({ shared: String(template.origin !== 'local') }),
      note: '',
      confirmLabel: m.artwork_update_confirm(),
      restoreFocusTo: trigger,
    })
    if (!confirmed) return
    if (!isCurrentTemplate(template)) throw new Error(m.artwork_update_changed())
    const update = updateArtwork(id, captureCurrentArtwork)
    rerender()
    await update
    showToast(m.artwork_update_saved())
  })()
    .catch((error: unknown) => showToast(errorText(error), 'error'))
    .finally(() => {
      confirming.delete(id)
      rerender()
    })
}

/**
 * Select parts of a world template on the map, then replace only those with committed art. The
 * confirmation names how many pixels change; declining keeps the selection for another try.
 */
export const requestTemplateAreaUpdate = (id: string, rerender: () => void): void => {
  if (currentSurface().kind !== 'world') {
    showToast(m.artwork_area_world_only(), 'warning')
    return
  }
  const started = startCaptureMode({
    purpose: 'update',
    capture: async (selection, _action, signal) => {
      let changedPixels = 0
      const update = updateArtwork(id, async (template) => {
        const current = await templatePixels(template)
        const indices = await captureTemplateArea(
          { ...template, indices: current },
          selection,
          signal,
        )
        signal.throwIfAborted()
        const changed = indices.reduce(
          (count, index, at) => count + Number(index !== current[at]),
          0,
        )
        if (changed === 0) throw new Error(m.artwork_area_unchanged())
        changedPixels = changed
        const trigger = deepActiveElement()
        const confirmed = await requestConfirmation({
          title: m.artwork_area_title({ count: changed, name: template.name }),
          body: m.artwork_area_body({ shared: String(template.origin !== 'local') }),
          note: '',
          confirmLabel: m.artwork_area_confirm(),
          restoreFocusTo: trigger,
        })
        signal.throwIfAborted()
        return confirmed ? indices : null
      })
      rerender()
      try {
        if (!(await update)) return m.artwork_area_template_unchanged()
      } finally {
        rerender()
      }
      showToast(m.artwork_area_updated({ count: changedPixels }))
      return null
    },
  })
  if (!started) showToast(m.artwork_area_leave_claim_mode(), 'warning')
}
