import { watch } from 'node:fs'
import { join } from 'node:path'

/** Watch development inputs without observing generated bundles and triggering reload loops. */
export const watchSources = (root, changed) => {
  const watchers = [
    ['src', false],
    ['../../packages/ui/src', true],
    ['../../packages/shared/src', true],
    ['../../packages/i18n/messages', true],
    // Compiling the catalog writes its cache into this directory, so only the settings count.
    ['../../packages/i18n/project.inlang', true, 'settings.json'],
  ].map(([directory, dependencies, only]) =>
    watch(join(root, directory), { recursive: true }, (_event, filename) => {
      if (only === undefined || filename === only) changed(dependencies)
    }),
  )
  return () => {
    for (const watcher of watchers) watcher.close()
  }
}
