import { type PlannerJob, planProposals, wallCentre, wallFills } from './capture-planning.js'

/**
 * The capture planner on a thread of its own, so an administrator can re-plan continuously while
 * the map stays smooth, and a lobby's wall is measured against the map without pausing its
 * countdown. Built into a string by `worker-plugin.mjs` and started from a Blob URL.
 */

self.onmessage = async ({ data }: MessageEvent<PlannerJob & { readonly id: number }>) => {
  try {
    switch (data.kind) {
      case 'plan': {
        const proposals = await planProposals(data)
        const buffers = proposals.flatMap(({ area }) => (area === null ? [] : [area.mask.buffer]))
        self.postMessage({ id: data.id, result: proposals }, { transfer: buffers })
        return
      }
      case 'centre': {
        const centre = await wallCentre(data)
        self.postMessage({ id: data.id, result: centre }, { transfer: [centre.centre.buffer] })
        return
      }
      case 'fills':
        self.postMessage({ id: data.id, result: await wallFills(data) })
        return
    }
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) })
  }
}
