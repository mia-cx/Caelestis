import type { AppearanceEditorIntent, AppearancePresetModel } from '../appearance/model.js'
import type { BackfillIntent, BackfillModel } from '../backfill/model.js'
import type { CaptureRunIntent, CaptureRunModel } from '../capture/model.js'
import type { ChallengesIntent, ChallengesModel } from '../challenges/model.js'
import type { ClaimModeIntent, ClaimModeModel } from '../claim/model.js'
import type { FinishCalendarIntent, FinishCalendarModel } from '../finish-calendar/model.js'
import type { FriendsMenuIntent, FriendsMenuModel } from '../friends/model.js'
import type { GuideIntent, GuideModel } from '../guide/model.js'
import type { EditLayoutIntent, EditLayoutModel } from '../layout/model.js'
import type { NotificationsIntent, NotificationsModel } from '../notifications/model.js'
import type { OverlayControlsIntent, OverlayControlsModel } from '../overlay/model.js'
import type { PainterMenuIntent, PainterMenuModel } from '../painter-menu/model.js'
import type { PanelIntent, PanelModel } from '../panel/model.js'
import type { PaletteProgressModel } from '../progress/model.js'
import type { ProgressDatesIntent, ProgressDatesModel } from '../progress-dates/model.js'
import type { RailControlModel } from '../rail/model.js'
import type { ServerDetailsIntent, ServerDetailsModel } from '../server-details/model.js'
import type { ExtensionSettingsModel, GlobalSettingsIntent } from '../settings/model.js'
import type { ShortcutHelpIntent, ShortcutHelpModel } from '../shortcut-help/model.js'
import type { Box } from '../studio/layout.js'
import type { StudioWindowId, TemplateStudioIntent, TemplateStudioModel } from '../studio/model.js'
import type { TagManagerIntent, TagManagerModel } from '../tags/model.js'

/**
 * Every custom element, by tag: the properties a host sets and the intent its `${tag}-intent`
 * event carries (`never` for elements without one).
 */
export interface CaelestisElementTable {
  'caelestis-backfill': { props: { model: BackfillModel }; intent: BackfillIntent }
  'caelestis-capture-run': { props: { model: CaptureRunModel }; intent: CaptureRunIntent }
  'caelestis-challenges': { props: { model: ChallengesModel }; intent: ChallengesIntent }
  'caelestis-claim-mode': { props: { model: ClaimModeModel }; intent: ClaimModeIntent }
  'caelestis-edit-layout': { props: { model: EditLayoutModel }; intent: EditLayoutIntent }
  'caelestis-extension-settings': {
    props: { model: ExtensionSettingsModel }
    intent: GlobalSettingsIntent
  }
  'caelestis-finish-calendar': {
    props: { model: FinishCalendarModel }
    intent: FinishCalendarIntent
  }
  'caelestis-friends': { props: { model: FriendsMenuModel }; intent: FriendsMenuIntent }
  'caelestis-guide': { props: { model: GuideModel }; intent: GuideIntent }
  'caelestis-notifications': { props: { model: NotificationsModel }; intent: NotificationsIntent }
  'caelestis-overlay-controls': {
    props: { model: OverlayControlsModel }
    intent: OverlayControlsIntent
  }
  'caelestis-painter-menu': {
    props: { model: PainterMenuModel | undefined }
    intent: PainterMenuIntent
  }
  'caelestis-palette-progress': { props: { model: PaletteProgressModel }; intent: never }
  'caelestis-progress-dates': { props: { model: ProgressDatesModel }; intent: ProgressDatesIntent }
  'caelestis-panel': { props: { model: PanelModel }; intent: PanelIntent }
  'caelestis-pixel-preset': {
    props: { model: AppearancePresetModel }
    intent: Extract<AppearanceEditorIntent, { type: 'pixel-preset' }>
  }
  'caelestis-rail-control': {
    props: {
      model: RailControlModel
      /** The page styles the host as one of its own buttons; the control draws only its icon. */
      plain: boolean
      /** A name shown beside its icon, as on a menu's full-width buttons; empty for none. */
      caption: string
    }
    intent: never
  }
  'caelestis-server-details': { props: { model: ServerDetailsModel }; intent: ServerDetailsIntent }
  'caelestis-shortcut-help': { props: { model: ShortcutHelpModel }; intent: ShortcutHelpIntent }
  'caelestis-studio-panels': {
    props: {
      model: TemplateStudioModel
      /** The windows, top to bottom, each the panels it holds as tabs. */
      groups: readonly (readonly StudioWindowId[])[]
    }
    intent: TemplateStudioIntent
  }
  'caelestis-tag-manager': { props: { model: TagManagerModel }; intent: TagManagerIntent }
  'caelestis-template-studio': {
    props: {
      model: TemplateStudioModel
      /** Where the draft, or the crop being drawn, sits on screen, in CSS pixels. */
      mapBox: Box | null
    }
    intent: TemplateStudioIntent
  }
}

export type CaelestisTag = keyof CaelestisElementTable
export type CaelestisElement<Tag extends CaelestisTag> = HTMLElement &
  CaelestisElementTable[Tag]['props']
export type CaelestisIntent<Tag extends CaelestisTag> = CaelestisElementTable[Tag]['intent']

/** Dispatches each intent from `host` as its composed `${tag}-intent` event. */
export const intentEmitter =
  <Tag extends CaelestisTag>(host: HTMLElement, tag: Tag) =>
  (detail: CaelestisIntent<Tag>): void => {
    host.dispatchEvent(new CustomEvent(`${tag}-intent`, { detail, bubbles: true, composed: true }))
  }
