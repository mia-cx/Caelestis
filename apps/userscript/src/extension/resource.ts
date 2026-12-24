import { readAsDataUrl } from '../storage-bridge/data-url.js'

declare const chrome: { readonly runtime: { getURL(path: string): string } }

/**
 * The extension's own copy of the userscript's `@resource` called `name`, as a `data:` URL.
 * `build.mjs` puts each one in `wasm/` and lets Wplace's pages load that folder, which a content
 * script needs before it can fetch from it.
 */
export const extensionResource = (name: string): Promise<string> =>
  readAsDataUrl(chrome.runtime.getURL(`wasm/${name}.wasm`))
