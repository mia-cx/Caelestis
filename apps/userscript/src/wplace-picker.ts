import { log } from './debug.js'
import { CLICK_SLOP_PX } from './map-pointer.js'
import { overlayIndexAt, pickedIndexAt, pickerPointAt } from './paint-cell.js'
import {
  forwardPaintMove,
  heldKeys,
  installHeldKeyTracker,
  isForwardedEvent,
  moveSamples,
  simulatedInputAllowed,
} from './simulated-input.js'
import { isMoving } from './templates/move.js'
import { activeNativeTool, OPEN_DIALOG } from './wplace-dom.js'
import { findWplaceLabelled } from './wplace-messages.js'
import { isPaintOpen, selectPaintColour } from './wplace-paint.js'
import { answerPickNow, installPickTileRoute } from './wplace-pick-tile.js'

/**
 * Colour picking, answered from source pixels rather than from the composited canvas.
 *
 * wplace already does this for their own overlays. Their picker samples `pickerPixels` — an
 * `ImageData` their alliance-template worker renders alongside the PNG, purely so the picker has
 * unblended colours to read — and only falls back to the placed pixel when the point misses it:
 *
 *     function Cr(tt){ if(!(r.template?.pickerPixels) || r.template.opacity<=0) return
 *                      ... if(gr.data[Xn+3]!==0) return Ah({r:…,g:…,b:…}) }
 *     function Ur(tt){ const Rt=Cr(tt); … r.onpick?.call(r, tt.x, tt.y, Rt) }
 *
 * Our overlay is not their overlay, so that path never sees it. Worse, their general canvas picker
 * can see every layer in the framebuffer: drafts, hover art and our mismatch marker can all become
 * the colour it quantises. This replaces that path with two unblended sources, in drawing order:
 * our template indices first, then the captured `pixel-art-layer` tile underneath. Draft and marker
 * layers are absent by construction rather than filtered after compositing.
 *
 * "Actually drawing" is the whole subtlety. A pixel whose colour is switched off is a pixel where
 * their canvas is what you can see, so picking there must return *their* placed colour — the filter
 * is a statement about what is shown, and picking should agree with it rather than with the file
 * behind it. Same for the wildcard index and anywhere outside a template.
 *
 * Stamp geometry is different. Size, rounding, offset and rotation change how a source cell is
 * drawn, but the transparent space they leave inside that cell still belongs to the same template
 * pixel. The picker therefore resolves the whole logical cell and never tests the rendered stamp.
 *
 * Follow-the-selection is the exception, and it has to be. Under that mode every colour but the one
 * in hand is out of sight, so answering only for what is drawn would mean the picker could only
 * ever hand back the colour already selected — it could not be used to *change* colour, which is
 * the whole of what it is for. The mode is a way of looking at one colour at a time, not a claim
 * that the rest of the template is not there, so the pick reads through it.
 *
 * Every answer selects its colour by clicking a Wplace swatch. On the world map Wplace flags an
 * untrusted swatch click on the account, so each gesture there has its own simulated-input switch:
 * `picker-reads-templates` for the picker tool, `middle-click-pick` for a middle click, and
 * `drag-pick` for picking on while the middle button stays down. With them off, Wplace's own picker
 * answers, from its picker tool or its own middle-click pick, and still gets the template colour:
 * the tile it reads the pick from holds that colour (see `wplace-pick-tile.ts`). Wplace's alliance
 * canvases (HQ, avatar, banner) check no input at all, so picks there always answer from the
 * template.
 */

const MIDDLE_BUTTON_MASK = 4

const exitNativePicker = (): void => {
  // World painting exits the picker when its swatch changes. Alliance painting does not, and its
  // picker button is not a toggle. Toggling the native eraser on and back off is the public route
  // to the neutral brush tool, so use it only if Wplace still has the picker active after rendering.
  requestAnimationFrame(() => {
    const button = activeNativeTool('color_picker')
    if (button === null) return
    const root = button.closest(OPEN_DIALOG) ?? document
    const eraser = findWplaceLabelled(root, 'button', 'eraser')
    if (eraser === null) return
    eraser.click()
    requestAnimationFrame(() => {
      const current = findWplaceLabelled(root, 'button', 'eraser')
      if (current?.getAttribute('aria-pressed') === 'true') current.click()
    })
  })
}

/**
 * Install source-only native picking and continuous middle-button overlay picking. Each gesture
 * reads its switches when it starts, so a gesture already under way finishes as it began.
 */
export const installColourPicker = (): void => {
  installHeldKeyTracker()
  installPickTileRoute()

  /**
   * The button of a press Wplace's own picker answers. Wplace picks on that press's `click` for the
   * left button and on its `mousedown` for the middle one, so the answer is armed there, at the
   * pointer of the very event Wplace reads.
   */
  let nativePickButton: number | null = null
  const answerNativePick = (event: MouseEvent): void => {
    if (event.button !== nativePickButton) return
    nativePickButton = null
    const target = event.target
    if (!(target instanceof Element)) return
    const point = pickerPointAt(target, event.clientX, event.clientY)
    if (point === null) return
    const index = overlayIndexAt(point.surface, point.x, point.y)
    if (index !== null) answerPickNow(point.x, point.y, index)
  }
  window.addEventListener(
    'mousedown',
    (event) => {
      if (event.button === 1) answerNativePick(event)
    },
    { capture: true },
  )

  type MiddlePick = {
    readonly pointerId: number
    readonly target: Element
    /** Whether moves keep picking, read from `drag-pick` when the button went down. */
    readonly drags: boolean
    lastIndex: number
    lastPosition: { clientX: number; clientY: number }
  }
  let middlePick: MiddlePick | null = null
  let pendingMiddleClick: MiddlePick | null = null
  const endMiddlePick = (released = false): void => {
    const pick = middlePick
    if (pick === null) return
    middlePick = null
    if (released) {
      // Compatibility mouseup/auxclick follow pointerup in the same browser task.
      setTimeout(() => {
        if (pendingMiddleClick === pick) pendingMiddleClick = null
      }, 0)
    } else {
      pendingMiddleClick = null
    }
    if (pick.target.hasPointerCapture(pick.pointerId)) {
      pick.target.releasePointerCapture(pick.pointerId)
    }
  }

  let pendingLeftPick: {
    readonly pointerId: number
    readonly target: EventTarget | null
    readonly x: number
    readonly y: number
    readonly until: number
  } | null = null

  /**
   * Replace Wplace's left-click pipette before Wplace handles the pointer sequence.
   *
   * Wplace ends picker mode during pointer handling, before a `click` listener would see it.
   * Capturing `pointerdown` on `window` preserves the active-tool signal and wins
   * without patching a Svelte store. The matching click is swallowed below so Wplace cannot run its
   * composited fallback after we have answered from source pixels.
   */
  window.addEventListener(
    'pointerdown',
    (event) => {
      // A new pointer sequence supersedes any pick that never produced its click.
      pendingLeftPick = null
      nativePickButton = null
      if (event.button !== 0 || !isPaintOpen() || activeNativeTool('color_picker') === null) return
      const target = event.target
      if (!(target instanceof Element)) return
      const point = pickerPointAt(target, event.clientX, event.clientY)
      if (point === null) return
      if (!simulatedInputAllowed('picker-reads-templates')) {
        // Only the world map gets here. Wplace's picker answers this press on its click.
        nativePickButton = 0
        return
      }

      // Claim the pick only once a swatch is set. Without a source answer (an empty or unloaded
      // pixel, or a colour with no swatch) Wplace's own picker answers and ends picker mode;
      // swallowing it would leave the picker on and eat every later click.
      const { x, y } = point
      const index = pickedIndexAt(point)
      if (index === null || !selectPaintColour(index)) {
        log('picker source has no colour here; Wplace picks', { x, y })
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      pendingLeftPick = {
        pointerId: event.pointerId,
        target: event.target,
        x: event.clientX,
        y: event.clientY,
        until: performance.now() + 1_000,
      }

      // Wplace's swatch normally exits this one-shot tool itself. Check after its render and only
      // use the picker button as a fallback if that state change did not happen.
      exitNativePicker()
      log('picked a colour from source pixels', { x, y, index })
    },
    { capture: true },
  )

  window.addEventListener(
    'pointercancel',
    (event) => {
      if (pendingLeftPick?.pointerId === event.pointerId) pendingLeftPick = null
    },
    { capture: true },
  )

  window.addEventListener(
    'pointerup',
    (event) => {
      const pending = pendingLeftPick
      if (pending?.pointerId !== event.pointerId) return
      // A browser dispatches the synthetic click before the next task. If it does not, this
      // gesture has ended and must not affect later input on the same canvas.
      setTimeout(() => {
        if (pendingLeftPick === pending) pendingLeftPick = null
      }, 0)
    },
    { capture: true },
  )

  window.addEventListener(
    'click',
    (event) => {
      answerNativePick(event)
      const pending = pendingLeftPick
      pendingLeftPick = null
      if (
        pending === null ||
        event.button !== 0 ||
        event.target !== pending.target ||
        performance.now() > pending.until ||
        Math.abs(event.clientX - pending.x) > CLICK_SLOP_PX ||
        Math.abs(event.clientY - pending.y) > CLICK_SLOP_PX
      )
        return
      event.preventDefault()
      event.stopImmediatePropagation()
    },
    { capture: true },
  )

  /**
   * Capture phase, on the window.
   *
   * Their handler is bound to the map canvas, so anything bound there competes on DOM order and
   * whichever ran first would depend on install timing. Capture on the window is unambiguous: it
   * runs on the way down, before the canvas is reached at all, which is the only way to answer a
   * pick *instead of* them rather than after them.
   */
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 1 || middlePick !== null) return
      pendingMiddleClick = null
      if (event.defaultPrevented || isMoving()) return
      const target = event.target
      if (!(target instanceof Element)) return
      const point = pickerPointAt(target, event.clientX, event.clientY)
      if (point === null) return
      // Their picker only exists inside a painting session, and the swatch we would press only
      // exists while the drawer is open. With it closed there is nothing to hand a colour to.
      if (!isPaintOpen()) return

      const index = overlayIndexAt(point.surface, point.x, point.y)
      if (index === null) return
      if (!simulatedInputAllowed('middle-click-pick')) {
        // Only the world map gets here. Wplace's own middle-click pick answers on its mousedown.
        nativePickButton = 1
        return
      }
      if (!selectPaintColour(index)) return

      // Only now, once the colour is actually set. Stopping the event on a pick we then failed to
      // answer would leave the middle click doing nothing at all, which is worse than their answer.
      //
      // A cancelled pointerdown stops the browser sending compatibility mouse events until release.
      // A drag pick forwards its own moves, so it cancels the press. A single pick leaves it
      // uncancelled, so the real `mousemove`s Wplace paints from keep coming, and the `mousedown`
      // listener below cancels the press there instead.
      const drags = simulatedInputAllowed('drag-pick')
      if (drags) event.preventDefault()
      event.stopImmediatePropagation()
      middlePick = {
        pointerId: event.pointerId,
        target,
        drags,
        lastIndex: index,
        lastPosition: { clientX: event.clientX, clientY: event.clientY },
      }
      pendingMiddleClick = middlePick
      target.setPointerCapture(event.pointerId)
      log('picked a colour from the overlay', { x: point.x, y: point.y, index })
    },
    { capture: true },
  )

  window.addEventListener(
    'pointermove',
    (event) => {
      if (isForwardedEvent(event)) return
      const pick = middlePick
      if (pick === null || pick.pointerId !== event.pointerId) return
      if ((event.buttons & MIDDLE_BUTTON_MASK) === 0 || !isPaintOpen() || isMoving()) {
        event.preventDefault()
        event.stopImmediatePropagation()
        // A middle release within a button chord arrives as pointermove rather than pointerup.
        endMiddlePick(event.button === 1 && (event.buttons & MIDDLE_BUTTON_MASK) === 0)
        return
      }
      // Without `drag-pick` the first pick stands, and Wplace sees only the real moves.
      if (!pick.drags) return
      // Capture retargets events to the initial element. Hit-test the actual cursor so controls
      // and positions outside the drawing surface never sample the map behind them.
      const target = document.elementFromPoint(event.clientX, event.clientY)
      if (target === null) return
      const point = pickerPointAt(target, event.clientX, event.clientY)
      if (point === null) return
      const movement = point.alliance === null ? 'mousemove' : 'pointermove'
      const from = pick.lastPosition
      pick.lastPosition = { clientX: event.clientX, clientY: event.clientY }
      // Only a held Space paints between events, so only then does every crossed cell need a pick.
      const start = heldKeys().space ? pickerPointAt(target, from.clientX, from.clientY) : null
      const samples = moveSamples(from, event, start, point)
      for (const [step, client] of samples.entries()) {
        const sample =
          step === samples.length - 1
            ? point
            : pickerPointAt(target, client.clientX, client.clientY)
        if (sample === null) continue
        // Advance with the old colour before changing the swatch: native lines include their
        // previous pixel. Then repaint only the new endpoint with its newly picked colour.
        forwardPaintMove(target, event, movement, client)
        const index = overlayIndexAt(sample.surface, sample.x, sample.y)
        if (index === null || index === pick.lastIndex) continue
        pick.lastIndex = index
        if (selectPaintColour(index)) forwardPaintMove(target, event, movement, client)
      }
    },
    { capture: true },
  )

  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    window.addEventListener(
      type,
      (event) => {
        if (middlePick?.pointerId !== event.pointerId) return
        event.preventDefault()
        event.stopImmediatePropagation()
        endMiddlePick(type === 'pointerup')
      },
      { capture: true },
    )
  }
  window.addEventListener('blur', () => endMiddlePick(), { capture: true })

  // The claimed press cannot start a native drag. A drag pick forwards its own moves so Wplace
  // updates its crosshair and the pixel painted by Space; a single pick lets the real ones through.
  for (const type of ['mousedown', 'mousemove', 'mouseup', 'auxclick'] as const) {
    window.addEventListener(
      type,
      (event) => {
        if (isForwardedEvent(event)) return
        const claimed =
          type === 'mousemove'
            ? middlePick?.drags === true
            : event.button === 1 && pendingMiddleClick !== null
        if (!claimed) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (type === 'auxclick') pendingMiddleClick = null
      },
      { capture: true },
    )
  }
}
