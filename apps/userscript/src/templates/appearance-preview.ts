import {
  type Appearance,
  type AppearanceSetting,
  type AppearanceSettingValue,
  withSetting,
} from './appearance.js'

type PreviewValue = AppearanceSettingValue<AppearanceSetting>

const previews = new Map<string, Map<AppearanceSetting, PreviewValue>>()
let revision = 0

/** Changes whenever any template's preview does, so a renderer can tell a settled frame cheaply. */
export const appearancePreviewRevision = (): number => revision

export const setAppearancePreview = <Setting extends AppearanceSetting>(
  id: string,
  property: Setting,
  value: AppearanceSettingValue<Setting>,
): void => {
  const preview = previews.get(id) ?? new Map<AppearanceSetting, PreviewValue>()
  preview.set(property, value)
  previews.set(id, preview)
  revision++
}

export const clearAppearancePreview = <Setting extends AppearanceSetting>(
  id: string,
  property?: Setting,
  expected?: AppearanceSettingValue<Setting>,
): void => {
  if (property === undefined) {
    if (previews.delete(id)) revision++
    return
  }
  const preview = previews.get(id)
  if (preview === undefined) return
  if (expected !== undefined && !Object.is(preview.get(property), expected)) return
  preview.delete(property)
  if (preview.size === 0) previews.delete(id)
  revision++
}

export const appearanceWithPreview = (id: string, appearance: Appearance): Appearance => {
  let result = appearance
  for (const [property, value] of previews.get(id) ?? []) {
    result = withSetting(result, property, value)
  }
  return result
}

export const hasAppearancePreview = (id: string): boolean => previews.has(id)
