/**
 * Static renders for translation context. Beside each screenshot, `snap` saves the page as one
 * HTML document with its message markers left in, so Glossa can show a translator's draft in the
 * real layout: it serves the render in a sandboxed iframe and swaps the marked text for the draft.
 *
 * `renderPage()` walks the live DOM and returns HTML that loads without scripts:
 * - Every open shadow root becomes declarative shadow DOM (`<template shadowrootmode="open">`).
 * - Every stylesheet, from `<style>`, `<link>` or `adoptedStyleSheets`, becomes a shared asset
 *   (`assets/<hash>.css`) linked from the root it styles, with the resources it loads inlined.
 * - Scripts, event handlers, embedded documents and `javascript:` URLs are dropped; images and
 *   canvases become assets; other external links are dropped.
 * - Form state, open dialogs, details and popovers, and scroll positions become attributes.
 *
 * It walks the DOM synchronously before its first `await`, so the render shows the page as it was
 * at the call, before `snap` strips the markers to measure them.
 */

/** Where a render's shared files live, relative to the capture directory. */
export const ASSET_DIR = 'assets'
/** The attribute that stands in for open state that only scripts can restore. */
export const OPEN_ATTRIBUTE = 'data-glossa-open'
/** The attribute recording an element's scroll offset as `<left>,<top>`. */
export const SCROLL_ATTRIBUTE = 'data-glossa-scroll'

/** A shared file's path: the first 16 hex digits of its SHA-256, and its extension. */
export const assetPath = (hash, extension) => `${ASSET_DIR}/${hash.slice(0, 16)}.${extension}`

/**
 * Matches the screenshots in a document nothing animates: the capture browser hides scrollbars
 * and runs every animation to its end. Linked into every root, since `*` stops at shadow roots.
 */
const FREEZE_CSS =
  '*,*::before,*::after{scrollbar-width:none!important;animation-duration:0s!important;' +
  'animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important}\n'

/** Elements left out of a render, in any namespace: scripts, other documents, inert content. */
const DROPPED_ELEMENTS = new Set([
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'template',
  // Each root's sheets are linked at its start instead.
  'style',
  'link',
  'audio',
  'source',
  'track',
  // Page metadata names external URLs; the render declares its own charset.
  'meta',
])
const VOID_ELEMENTS = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'wbr'])
/** Attributes that do nothing without scripts, or that a render replaces. */
const DROPPED_ATTRIBUTES = new Set([
  'autofocus',
  'nonce',
  'integrity',
  'loading',
  'srcset',
  'imagesrcset',
  'sizes',
])
const URL_ATTRIBUTES = new Set([
  'href',
  'xlink:href',
  'src',
  'poster',
  'action',
  'formaction',
  'data',
  'background',
  'cite',
  'ping',
])
/** URL attributes that load something to show, which a render keeps as an asset. */
const RESOURCE_ATTRIBUTES = new Set(['src', 'poster', 'href', 'xlink:href'])
const LINK_ELEMENTS = new Set(['a', 'area'])

/**
 * What a render does with the attribute `name="value"` on a `tag` element:
 * - `drop` it: event handlers, `javascript:` URLs, external URLs that load nothing to show.
 * - `keep` it as it is, including fragment (`#id`) and `data:` URLs.
 * - `link`: a link to elsewhere, which becomes `#` so link styles still apply.
 * - `inline`: something it shows, such as an image, which becomes an asset.
 */
export const attributeTreatment = (tag, name, value) => {
  if (/^on/i.test(name) || DROPPED_ATTRIBUTES.has(name)) return 'drop'
  // A video shows its poster; its frames would be the largest files by far.
  if (tag === 'video' && name === 'src') return 'drop'
  // Browsers ignore tabs and newlines in a URL and leading spaces and controls before it.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: those controls are what it strips.
  const url = value.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '')
  if (/^javascript:/i.test(url)) return 'drop'
  if (!URL_ATTRIBUTES.has(name) || url.startsWith('#') || /^data:/i.test(url)) return 'keep'
  if (LINK_ELEMENTS.has(tag) && (name === 'href' || name === 'xlink:href')) return 'link'
  return RESOURCE_ATTRIBUTES.has(name) ? 'inline' : 'drop'
}

/**
 * State pseudo-classes nothing can reproduce without scripts, and what a render matches instead:
 * the open attribute it records, and every element for `:defined`, since no custom element is
 * defined in a render but every one was in the page.
 */
const STATE_PSEUDOS = /:(popover-open|modal|open|defined)(?![\w-])/g

/** Rewrites `css` for a static render: state pseudo-classes become what the render records. */
export const rewriteStatePseudos = (css) =>
  css.replace(STATE_PSEUDOS, (_, pseudo) =>
    pseudo === 'defined' ? ':is(*)' : `[${OPEN_ATTRIBUTE}]`,
  )

/** Chromium serializes every CSS URL as `url("…")`, escaping quotes and backslashes. */
const CSS_URL = /url\("((?:[^"\\]|\\.)*)"\)/g
const unescapeCss = (text) => text.replace(/\\(.)/g, '$1')

/** The URLs `css` loads from, skipping `data:` and fragment URLs, which need nothing. */
export const cssUrls = (css) =>
  [...css.matchAll(CSS_URL)]
    .map((match) => unescapeCss(match[1]))
    .filter((url) => !url.startsWith('#') && !/^data:/i.test(url))

/**
 * `css` with each URL replaced by `replacements.get(url)`. A URL with no replacement, which could
 * not be loaded, becomes an empty `data:` URL.
 */
export const replaceCssUrls = (css, replacements) =>
  css.replace(CSS_URL, (whole, raw) => {
    const url = unescapeCss(raw)
    if (url.startsWith('#') || /^data:/i.test(url)) return whole
    return `url("${(replacements.get(url) ?? 'data:,').replace(/["\\]/g, '\\$&')}")`
  })

const escapeText = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const escapeAttribute = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
const attribute = (name, value) => ` ${name}="${escapeAttribute(value)}"`

/** File extensions for the resource types a render keeps. */
const EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'font/woff2': 'woff2',
  'font/woff': 'woff',
}

/** Loads of each URL this page made, so a resource every snap shows is fetched once. */
const fetched = new Map()
const load = (url) => {
  if (!fetched.has(url))
    fetched.set(
      url,
      fetch(url).then(
        async (response) => {
          if (!response.ok) return null
          const type = (response.headers.get('content-type') ?? '').split(';')[0].trim()
          return { type, bytes: new Uint8Array(await response.arrayBuffer()) }
        },
        () => null,
      ),
    )
  return fetched.get(url)
}

const absolute = (url, base) => {
  try {
    return new URL(url, base).href
  } catch {
    return null
  }
}

/** `css` with every resource it loads, resolved against `base`, inlined as a `data:` URL. */
const inlineCss = async (css, base) => {
  const replacements = new Map()
  await Promise.all(
    cssUrls(css).map(async (url) => {
      const resolved = absolute(url, base)
      const loaded = resolved && (await load(resolved))
      if (loaded)
        replacements.set(
          url,
          `data:${loaded.type || 'application/octet-stream'};base64,${loaded.bytes.toBase64()}`,
        )
    }),
  )
  return rewriteStatePseudos(replaceCssUrls(css, replacements))
}

/** Assets the driver has written for this page, so each crosses CDP once. */
const delivered = new Set()

/** Collects the shared files one render links to; `fresh` holds those the driver lacks. */
const createAssets = () => {
  const fresh = new Map()
  const store = async (bytes, extension, payload) => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const path = assetPath(digest.toHex(), extension)
    if (!delivered.has(path) && !fresh.has(path)) fresh.set(path, { path, ...payload })
    return path
  }
  return {
    fresh,
    css: (text) => store(new TextEncoder().encode(text), 'css', { text }),
    bytes: (bytes, extension) => store(bytes, extension, { base64: bytes.toBase64() }),
  }
}

/** Each rule's text in `sheet` with the base its URLs resolve against; `@import`s flattened. */
const sheetSources = (sheet) => {
  let rules
  try {
    rules = [...sheet.cssRules]
  } catch {
    // A cross-origin sheet hides its rules.
    console.warn(`[context] render left out the stylesheet ${sheet.href}`)
    return []
  }
  const base = sheet.href ?? document.baseURI
  return rules.flatMap((rule) =>
    rule instanceof CSSImportRule
      ? rule.styleSheet
        ? sheetSources(rule.styleSheet)
        : []
      : [{ text: rule.cssText, base }],
  )
}

/** Turns the live DOM into render HTML; see the module comment. */
const createSerializer = () => {
  const assets = createAssets()
  const freeze = assets.css(FREEZE_CSS)
  const linkTag = (href, media) =>
    `<link rel="stylesheet" href="../${href}"${media ? attribute('media', media) : ''}>`

  /** Links to every stylesheet that styles `root`, in cascade order, then the freeze sheet. */
  const rootLinks = (root) => {
    const sheets = [...root.styleSheets, ...(root.adoptedStyleSheets ?? [])].filter(
      (sheet) => !sheet.disabled,
    )
    return [
      ...sheets.map((sheet) => {
        const sources = sheetSources(sheet)
        return Promise.all(sources.map(({ text, base }) => inlineCss(text, base)))
          .then((texts) => assets.css(`${texts.join('\n')}\n`))
          .then((path) => linkTag(path, sheet.media.mediaText))
      }),
      freeze.then((path) => linkTag(path)),
    ]
  }

  /** The asset path for the resource at `url`, keeping its fragment; null if it won't load. */
  const resource = async (url) => {
    const resolved = absolute(url, document.baseURI)
    const loaded = resolved && (await load(resolved))
    if (!loaded) return null
    const path = await assets.bytes(loaded.bytes, EXTENSIONS[loaded.type] ?? 'bin')
    return `../${path}${new URL(resolved).hash}`
  }

  /** Whether `element` is open in a way only a script can restore. */
  const isOpen = (element) => {
    if ((element.localName === 'details' || element.localName === 'dialog') && element.open)
      return true
    return [':popover-open', ':modal', ':open'].some((pseudo) => {
      try {
        return element.matches(pseudo)
      } catch {
        return false
      }
    })
  }

  /**
   * Inline styles that put a top-layer element (a modal dialog or a showing popover) where it
   * showed, on top: a render has no top layer, and its own rules may place it from its anchor.
   */
  const liftedStyle = (element) => {
    const box = element.getBoundingClientRect()
    const display = getComputedStyle(element).display
    return [
      'position:fixed',
      'inset:auto',
      `left:${box.left}px`,
      `top:${box.top}px`,
      `width:${box.width}px`,
      `height:${box.height}px`,
      'margin:0',
      'box-sizing:border-box',
      'max-width:none',
      'max-height:none',
      'transform:none',
      'translate:none',
      'scale:none',
      `display:${display}`,
      'z-index:2147483647',
    ]
      .map((rule) => `${rule}!important`)
      .join(';')
  }

  /** A stand-in for a top-layer element's `::backdrop`, or nothing when it shows none. */
  const backdrop = (element) => {
    const style = getComputedStyle(element, '::backdrop')
    const background = style.background
    const filter = style.backdropFilter
    if (
      style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
      style.backgroundImage === 'none' &&
      filter === 'none'
    )
      return ''
    const rules = `position:fixed;inset:0;z-index:2147483647;background:${background};backdrop-filter:${filter}`
    return `<div data-glossa-backdrop${attribute('style', rules)}></div>`
  }

  /** A canvas's pixels as an `<img>`'s source, and the box it filled. */
  const canvasImage = (canvas) => {
    const style = getComputedStyle(canvas)
    const box = `width:${style.width};height:${style.height};box-sizing:${style.boxSizing};image-rendering:${style.imageRendering}`
    let source = null
    try {
      const url = canvas.toDataURL('image/png')
      if (url !== 'data:,') source = Uint8Array.fromBase64(url.slice(url.indexOf(',') + 1))
    } catch {
      // A tainted canvas, or one handed to a worker, cannot be read.
    }
    return {
      box,
      src: source && assets.bytes(source, 'png').then((path) => `../${path}`),
    }
  }

  const element = (node, out) => {
    const html = node.namespaceURI === 'http://www.w3.org/1999/xhtml'
    const name = node.localName
    if (DROPPED_ELEMENTS.has(name)) return
    const canvas = html && name === 'canvas' ? canvasImage(node) : null
    const tag = canvas ? 'img' : name
    const attributes = new Map()
    const styles = []
    for (const { name: key, value } of node.attributes) {
      const treatment = attributeTreatment(name, key, value)
      if (treatment === 'drop') continue
      if (treatment === 'link') attributes.set(key, '#')
      else if (treatment === 'inline')
        attributes.set(
          key,
          resource(name === 'img' && key === 'src' ? node.currentSrc || value : value),
        )
      else if (key === 'style') styles.push(inlineCss(value, document.baseURI))
      else attributes.set(key, value)
    }
    if (canvas) {
      if (canvas.src) attributes.set('src', canvas.src)
      styles.push(canvas.box)
    }
    if (html && name === 'input' && node.type !== 'file') {
      attributes.set('value', node.value)
      if (node.type === 'checkbox' || node.type === 'radio')
        if (node.checked) attributes.set('checked', '')
        else attributes.delete('checked')
    }
    if (html && name === 'option')
      if (node.selected) attributes.set('selected', '')
      else attributes.delete('selected')
    let lifted = false
    if (isOpen(node)) {
      attributes.set(OPEN_ATTRIBUTE, '')
      lifted =
        node.matches(':modal') || (node.hasAttribute('popover') && node.matches(':popover-open'))
    }
    if (lifted) {
      out.push(backdrop(node))
      styles.push(liftedStyle(node))
    }
    if (node.scrollLeft !== 0 || node.scrollTop !== 0)
      attributes.set(
        SCROLL_ATTRIBUTE,
        `${Math.round(node.scrollLeft)},${Math.round(node.scrollTop)}`,
      )
    if (styles.length > 0)
      attributes.set(
        'style',
        Promise.all(styles).then((parts) => parts.filter(Boolean).join(';')),
      )

    out.push(`<${tag}`)
    for (const [key, value] of attributes)
      out.push(
        typeof value === 'string'
          ? attribute(key, value)
          : value.then((resolved) => (resolved === null ? '' : attribute(key, resolved))),
      )
    out.push('>')
    if (html && name === 'head') {
      out.push('<meta charset="utf-8">')
      out.push(...rootLinks(document))
    }
    if (canvas || (html && VOID_ELEMENTS.has(name))) return
    if (node.shadowRoot) {
      out.push(
        `<template shadowrootmode="open"${node.shadowRoot.delegatesFocus ? ' shadowrootdelegatesfocus' : ''}>`,
      )
      out.push(...rootLinks(node.shadowRoot))
      children(node.shadowRoot, out)
      out.push('</template>')
    }
    if (html && name === 'textarea') out.push(escapeText(node.value))
    else children(node, out)
    out.push(`</${tag}>`)
  }

  const children = (parent, out) => {
    for (const child of parent.childNodes)
      if (child.nodeType === Node.TEXT_NODE) out.push(escapeText(child.data))
      else if (child.nodeType === Node.ELEMENT_NODE) element(child, out)
  }

  return { assets, element }
}

/**
 * Renders the page as static HTML. Resolves to the HTML, the viewport it was laid out in (CSS
 * pixels), the shared files it links to that the driver hasn't got yet, and `delivered`, to call
 * once the driver has written them.
 */
export const renderPage = async () => {
  const { assets, element } = createSerializer()
  const out = [document.doctype ? '<!doctype html>' : '']
  element(document.documentElement, out)
  const viewport = { width: innerWidth, height: innerHeight }
  const html = (await Promise.all(out)).join('')
  const fresh = [...assets.fresh.values()]
  return {
    html,
    viewport,
    assets: fresh,
    delivered: () => {
      for (const { path } of fresh) delivered.add(path)
    },
  }
}
