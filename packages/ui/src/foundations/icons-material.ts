/**
 * Every glyph Caelestis draws, named once.
 *
 * wplace renders Material Symbols (outlined style, weight 400, optical size 24), so ours come from
 * the same family through Iconify's per-icon modules. Importing one module per glyph keeps the
 * bundle to the icons actually used. Base names are the filled variants, which is what wplace's own
 * rail shows; `-outline` variants are chosen only where the filled glyph loses its meaning at 16px.
 */
import acUnit from '@iconify-icons/material-symbols/ac-unit'
import accountTree from '@iconify-icons/material-symbols/account-tree'
import add from '@iconify-icons/material-symbols/add'
import addPhotoAlternate from '@iconify-icons/material-symbols/add-photo-alternate'
import arrowBack from '@iconify-icons/material-symbols/arrow-back'
import arrowRight from '@iconify-icons/material-symbols/arrow-right'
import arrowSelectorTool from '@iconify-icons/material-symbols/arrow-selector-tool'
import block from '@iconify-icons/material-symbols/block'
import brushGlyph from '@iconify-icons/material-symbols/brush'
import bugReport from '@iconify-icons/material-symbols/bug-report'
import calendarAddOn from '@iconify-icons/material-symbols/calendar-add-on'
import calendarMonth from '@iconify-icons/material-symbols/calendar-month'
import check from '@iconify-icons/material-symbols/check'
import chevronLeft from '@iconify-icons/material-symbols/chevron-left'
import chevronRight from '@iconify-icons/material-symbols/chevron-right'
import circleGlyph from '@iconify-icons/material-symbols/circle'
import close from '@iconify-icons/material-symbols/close'
import contentCopy from '@iconify-icons/material-symbols/content-copy'
import createNewFolder from '@iconify-icons/material-symbols/create-new-folder'
import darkMode from '@iconify-icons/material-symbols/dark-mode'
import deleteOutline from '@iconify-icons/material-symbols/delete-outline'
import dns from '@iconify-icons/material-symbols/dns'
import download from '@iconify-icons/material-symbols/download'
import editGlyph from '@iconify-icons/material-symbols/edit'
import editOutline from '@iconify-icons/material-symbols/edit-outline'
import error from '@iconify-icons/material-symbols/error'
import extension from '@iconify-icons/material-symbols/extension'
import featuredSeasonalAndGifts from '@iconify-icons/material-symbols/featured-seasonal-and-gifts'
import filterAltOutline from '@iconify-icons/material-symbols/filter-alt-outline'
import fitScreen from '@iconify-icons/material-symbols/fit-screen'
import flag from '@iconify-icons/material-symbols/flag'
import folder from '@iconify-icons/material-symbols/folder'
import frameExclamation from '@iconify-icons/material-symbols/frame-exclamation'
import grid3x3 from '@iconify-icons/material-symbols/grid-3x3'
import gridView from '@iconify-icons/material-symbols/grid-view'
import groups from '@iconify-icons/material-symbols/groups'
import history from '@iconify-icons/material-symbols/history'
import image from '@iconify-icons/material-symbols/image'
import info from '@iconify-icons/material-symbols/info'
import inkEraser from '@iconify-icons/material-symbols/ink-eraser'
import inkPen from '@iconify-icons/material-symbols/ink-pen'
import keyboard from '@iconify-icons/material-symbols/keyboard'
import keyboardArrowDown from '@iconify-icons/material-symbols/keyboard-arrow-down'
import keyboardArrowUp from '@iconify-icons/material-symbols/keyboard-arrow-up'
import labelOutline from '@iconify-icons/material-symbols/label-outline'
import lassoSelect from '@iconify-icons/material-symbols/lasso-select'
import lightMode from '@iconify-icons/material-symbols/light-mode'
import lineCurve from '@iconify-icons/material-symbols/line-curve'
import moreVert from '@iconify-icons/material-symbols/more-vert'
import nearMe from '@iconify-icons/material-symbols/near-me'
import notifications from '@iconify-icons/material-symbols/notifications-outline'
import openInNew from '@iconify-icons/material-symbols/open-in-new'
import openWith from '@iconify-icons/material-symbols/open-with'
import palette from '@iconify-icons/material-symbols/palette'
import panTool from '@iconify-icons/material-symbols/pan-tool'
import pause from '@iconify-icons/material-symbols/pause'
import pentagonGlyph from '@iconify-icons/material-symbols/pentagon'
import personAdd from '@iconify-icons/material-symbols/person-add'
import personHeart from '@iconify-icons/material-symbols/person-heart'
import personPinCircle from '@iconify-icons/material-symbols/person-pin-circle'
import photoCamera from '@iconify-icons/material-symbols/photo-camera'
import playArrow from '@iconify-icons/material-symbols/play-arrow'
import rectangleGlyph from '@iconify-icons/material-symbols/rectangle'
import redo from '@iconify-icons/material-symbols/redo'
import refresh from '@iconify-icons/material-symbols/refresh'
import remove from '@iconify-icons/material-symbols/remove'
import search from '@iconify-icons/material-symbols/search'
import select from '@iconify-icons/material-symbols/select'
import settings from '@iconify-icons/material-symbols/settings'
import share from '@iconify-icons/material-symbols/share'
import shield from '@iconify-icons/material-symbols/shield'
import sortByAlphaRounded from '@iconify-icons/material-symbols/sort-by-alpha-rounded'
import spaceDashboardOutline from '@iconify-icons/material-symbols/space-dashboard-outline'
import speed from '@iconify-icons/material-symbols/speed'
import starGlyph from '@iconify-icons/material-symbols/star'
import straighten from '@iconify-icons/material-symbols/straighten'
import taskAlt from '@iconify-icons/material-symbols/task-alt'
import tune from '@iconify-icons/material-symbols/tune'
import undo from '@iconify-icons/material-symbols/undo'
import unfoldMore from '@iconify-icons/material-symbols/unfold-more'
import uploadFileOutline from '@iconify-icons/material-symbols/upload-file-outline'
import viewSidebarOutline from '@iconify-icons/material-symbols/view-sidebar-outline'
import visibility from '@iconify-icons/material-symbols/visibility'
import visibilityOff from '@iconify-icons/material-symbols/visibility-off'
import wallArt from '@iconify-icons/material-symbols/wall-art'
import warning from '@iconify-icons/material-symbols/warning'
// Brand marks are not Material Symbols; Simple Icons is the Iconify set for those.
import discord from '@iconify-icons/simple-icons/discord'
import github from '@iconify-icons/simple-icons/github'
import { markerGroup, overflowMarkers, selectedColour, targetMarkers } from './icons-drawn.js'

/** The subset of Iconify's icon record the renderer reads. */
export interface IconData {
  readonly body: string
  readonly width?: number | undefined
  readonly height?: number | undefined
}

/** Pin the exported type to the local `IconData` so the declaration stays portable across packages. */
const define = <const Icons extends Record<string, IconData>>(
  icons: Icons,
): { readonly [Name in keyof Icons]: IconData } => icons

export const ICONS = define({
  add,
  archive: history,
  arrowBack,
  ban: block,
  bug: bugReport,
  calendarAdd: calendarAddOn,
  calendar: calendarMonth,
  bell: notifications,
  capture: select,
  caret: arrowRight,
  challenges: featuredSeasonalAndGifts,
  check,
  chevronLeft,
  chevronRight,
  claims: flag,
  close,
  createFolder: createNewFolder,
  darkMode,
  duplicate: contentCopy,
  discord,
  dock: viewSidebarOutline,
  download,
  error,
  expandLess: keyboardArrowUp,
  expandMore: keyboardArrowDown,
  extension,
  eye: visibility,
  painters: groups,
  presence: personPinCircle,
  paintedArt: wallArt,
  eyeOff: visibilityOff,
  filter: filterAltOutline,
  friends: personHeart,
  addFriend: personAdd,
  flyTo: nearMe,
  fitScreen,
  flag,
  folder,
  github,
  gridView,
  image,
  info,
  kebab: moreVert,
  keyboard,
  layout: spaceDashboardOutline,
  lightMode,
  markerGroup,
  measure: straighten,
  mismatchMarkers: frameExclamation,
  move: openWith,
  newTemplate: addPhotoAlternate,
  overflowMarkers,
  toolSelect: arrowSelectorTool,
  toolDirect: nearMe,
  toolLasso: lassoSelect,
  toolHand: panTool,
  toolPen: inkPen,
  toolAddAnchor: add,
  toolDeleteAnchor: remove,
  toolAnchor: lineCurve,
  toolPencil: editGlyph,
  toolBrush: brushGlyph,
  toolEraser: inkEraser,
  toolRectangle: rectangleGlyph,
  toolEllipse: circleGlyph,
  toolPolygon: pentagonGlyph,
  toolStar: starGlyph,
  palette,
  pause,
  play: playArrow,
  popout: openInNew,
  redo,
  remove,
  rename: editOutline,
  reset: refresh,
  search,
  selectedColour,
  server: dns,
  settings,
  share,
  shield,
  snapshot: photoCamera,
  snowflake: acUnit,
  sort: sortByAlphaRounded,
  speed,
  tag: labelOutline,
  targetMarkers,
  taskAlt,
  tileBorders: grid3x3,
  trash: deleteOutline,
  treeView: accountTree,
  tune,
  undo,
  unfoldMore,
  uploadFile: uploadFileOutline,
  warning,
})

export type IconName = keyof typeof ICONS
