import BackfillElement from './Backfill.element.svelte'
import CaptureRunElement from './CaptureRun.element.svelte'
import ChallengesElement from './Challenges.element.svelte'
import ClaimModeElement from './ClaimMode.element.svelte'
import EditLayoutElement from './EditLayout.element.svelte'
import ExtensionSettingsElement from './ExtensionSettings.element.svelte'
import FinishCalendarElement from './FinishCalendar.element.svelte'
import FriendsElement from './Friends.element.svelte'
import GuideElement from './Guide.element.svelte'
import NotificationsElement from './Notifications.element.svelte'
import OverlayControlsElement from './OverlayControls.element.svelte'
import PainterMenuElement from './PainterMenu.element.svelte'
import PaletteProgressElement from './PaletteProgress.element.svelte'
import PanelElement from './Panel.element.svelte'
import PixelPresetElement from './PixelPreset.element.svelte'
import ProgressDatesElement from './ProgressDates.element.svelte'
import RailControlElement from './RailControl.element.svelte'
import type { CaelestisElement, CaelestisIntent, CaelestisTag } from './registry.js'
import ServerDetailsElement from './ServerDetails.element.svelte'
import ShortcutHelpElement from './ShortcutHelp.element.svelte'
import StudioPanelsElement from './StudioPanels.element.svelte'
import TagManagerElement from './TagManager.element.svelte'
import TemplateStudioElement from './TemplateStudio.element.svelte'

export * from '../appearance/marker-draw.js'
export type * from '../appearance/model.js'
export * from '../appearance/sprite.js'
export * from '../appearance/values.js'
export type * from '../backfill/model.js'
export type * from '../capture/model.js'
export type * from '../challenges/model.js'
export type * from '../claim/model.js'
export {
  CLAIM_TOOL_GROUPS,
  claimToolEntry,
  claimToolForKey,
  clampClaimOption,
} from '../claim/model.js'
export type * from '../finish-calendar/model.js'
// The userscript bundles this entry as a separate module instance, so it needs its own export.
export { drawIcon, type IconSet, useIconSet } from '../foundations/icons.svelte.js'
export { slot } from '../foundations/sentence.js'
export type * from '../friends/model.js'
export type * from '../guide/model.js'
export type * from '../layout/model.js'
export type * from '../notifications/model.js'
export type * from '../overlay/model.js'
export type * from '../painter-menu/model.js'
export type * from '../panel/model.js'
export type * from '../progress/model.js'
export type * from '../progress-dates/model.js'
export type * from '../rail/model.js'
export type * from '../server-details/model.js'
export type * from '../settings/model.js'
export type * from '../shortcut-help/model.js'
export type * from '../tags/model.js'
export type * from '../tree/model.js'
export type {
  CaelestisElement,
  CaelestisIntent,
  CaelestisTag,
} from './registry.js'

const ELEMENTS: Readonly<Record<CaelestisTag, { readonly element?: typeof HTMLElement }>> = {
  'caelestis-backfill': BackfillElement,
  'caelestis-capture-run': CaptureRunElement,
  'caelestis-challenges': ChallengesElement,
  'caelestis-claim-mode': ClaimModeElement,
  'caelestis-edit-layout': EditLayoutElement,
  'caelestis-extension-settings': ExtensionSettingsElement,
  'caelestis-finish-calendar': FinishCalendarElement,
  'caelestis-friends': FriendsElement,
  'caelestis-guide': GuideElement,
  'caelestis-notifications': NotificationsElement,
  'caelestis-overlay-controls': OverlayControlsElement,
  'caelestis-painter-menu': PainterMenuElement,
  'caelestis-palette-progress': PaletteProgressElement,
  'caelestis-progress-dates': ProgressDatesElement,
  'caelestis-panel': PanelElement,
  'caelestis-pixel-preset': PixelPresetElement,
  'caelestis-rail-control': RailControlElement,
  'caelestis-server-details': ServerDetailsElement,
  'caelestis-shortcut-help': ShortcutHelpElement,
  'caelestis-studio-panels': StudioPanelsElement,
  'caelestis-tag-manager': TagManagerElement,
  'caelestis-template-studio': TemplateStudioElement,
}

/** Browser-only and idempotent, so a userscript injected twice can call it again. */
export const registerCaelestisUi = (): void => {
  if (typeof customElements === 'undefined') return
  for (const [tag, { element }] of Object.entries(ELEMENTS)) {
    if (element !== undefined && customElements.get(tag) === undefined) {
      customElements.define(tag, element)
    }
  }
}

type ElementTagMap = { [Tag in CaelestisTag]: CaelestisElement<Tag> }
type IntentEventMap = {
  [Tag in CaelestisTag as [CaelestisIntent<Tag>] extends [never]
    ? never
    : `${Tag}-intent`]: CustomEvent<CaelestisIntent<Tag>>
}

declare global {
  interface HTMLElementTagNameMap extends ElementTagMap {}
  interface HTMLElementEventMap extends IntentEventMap {}
}
