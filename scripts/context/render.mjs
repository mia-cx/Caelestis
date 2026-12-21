/**
 * Static renders for translation context. Beside each screenshot, `snap` saves the page as one
 * HTML document with its message markers left in, so Glossa can show a translator's draft in the
 * real layout: it serves the render in a sandboxed iframe and swaps the marked text for the draft.
 *
 * `renderPage()` walks the live DOM and returns HTML that loads without scripts:
 * - Every open shadow root becomes declarative shadow DOM (`<template shadowrootmode="open">`).
 * - Every stylesheet, from `<style>`, `<link>` or `adoptedStyleSheets`, becomes a shared asset
 *   (`assets/<hash>.css`) linked from the root it styles, with the resources it loads inlined.
 * - Scripts, event handlers and `javascript:` URLs are dropped, and embedded documents become
 *   empty boxes. Images and canvases become assets; other external links are dropped.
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
  'frame',
  'frameset',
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
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
/**
 * Elements a render replaces, and with what: a canvas with an image of its pixels, an embedded
 * document with an empty box of its size.
 */
const STAND_INS = { canvas: 'img', iframe: 'div', object: 'div', embed: 'div' }
/** The properties that keep a stand-in in its original's box. */
const STAND_IN_BOX = [
  'display',
  'width',
  'height',
  'box-sizing',
  'vertical-align',
  'image-rendering',
  'object-fit',
  'object-position',
]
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

/** A media feature that follows the viewer's settings, with or without a value. */
const PREFERENCE =
  /\(\s*((?:prefers-[a-z-]+|forced-colors|inverted-colors)(?:\s*:\s*[a-z-]+)?)\s*\)/gi
/** Conditions that always and never hold, valid anywhere a media feature is. */
const ALWAYS = '(min-width: 0px)'
const NEVER = '(max-width: -1px)'
/** A `color-scheme` that lets the viewer's setting choose. */
const EITHER_SCHEME = /(color-scheme\s*:\s*)(?:light\s+dark|dark\s+light)/gi

/**
 * Settles `css` (a stylesheet or a `media` list) to the capture's settings, so a render looks like
 * its screenshot whatever the translator's own: each preference query becomes a condition that
 * always or never holds, as `matches` (a media query → boolean) says, and a `color-scheme` that
 * offers both becomes the one the capture used.
 */
export const resolvePreferences = (css, matches) =>
  css
    .replace(PREFERENCE, (_, feature) => (matches(`(${feature})`) ? ALWAYS : NEVER))
    .replace(
      EITHER_SCHEME,
      (_, property) => `${property}${matches('(prefers-color-scheme: dark)') ? 'dark' : 'light'}`,
    )

/** The capture browser's own answer to a media query. */
const capturedMatches = (query) => matchMedia(query).matches

/** A CSS `url()`, its URL double-quoted, single-quoted or bare. */
const CSS_URL = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"'()]*))\s*\)/gi
const urlOf = (match) => (match[1] ?? match[2] ?? match[3]).replace(/\\(.)/g, '$1')
const needsNothing = (url) => url.startsWith('#') || /^data:/i.test(url)

/** The URLs `css` loads from, skipping `data:` and fragment URLs, which need nothing. */
export const cssUrls = (css) =>
  [...css.matchAll(CSS_URL)].map(urlOf).filter((url) => !needsNothing(url))

/**
 * `css` with each URL replaced by `replacements.get(url)`. A URL with no replacement, which could
 * not be loaded, becomes an empty `data:` URL.
 */
export const replaceCssUrls = (css, replacements) =>
  css.replace(CSS_URL, (...match) => {
    const url = urlOf(match)
    if (needsNothing(url)) return match[0]
    return `url("${(replacements.get(url) ?? 'data:,').replace(/["\\]/g, '\\$&')}")`
  })

/**
 * Whether an element with the computed `style` is the containing block of its `position: fixed`
 * descendants, in place of the viewport. A query container is not: `container-type` no longer
 * implies layout containment.
 */
export const holdsFixedDescendants = (style) =>
  ['transform', 'translate', 'scale', 'rotate', 'perspective', 'filter', 'backdropFilter'].some(
    (property) => style[property] !== 'none',
  ) ||
  /layout|paint|strict|content/.test(style.contain) ||
  /transform|translate|scale|rotate|perspective|filter/.test(style.willChange)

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
  return resolvePreferences(rewriteStatePseudos(replaceCssUrls(css, replacements)), capturedMatches)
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

/**
 * The text a `<style>` element's sheet was parsed from, unless a script has since changed its rules.
 * Preferred over the rules' own text: Chromium serializes a shorthand set from `var()`, such as
 * `font: var(--font)`, as empty longhands.
 */
const styleSource = (sheet) => {
  const node = sheet.ownerNode
  if (!node || node.localName !== 'style') return null
  const text = node.textContent
  // An `@import` loads another sheet, which only the rules can flatten.
  if (/@import/i.test(text)) return null
  const parsed = new CSSStyleSheet()
  parsed.replaceSync(text)
  return parsed.cssRules.length === sheet.cssRules.length ? text : null
}

/** Each rule's text in `sheet` with the base its URLs resolve against; `@import`s flattened. */
const sheetSources = (sheet) => {
  const base = sheet.href ?? document.baseURI
  const source = styleSource(sheet)
  if (source !== null) return [{ text: source, base }]
  let rules
  try {
    rules = [...sheet.cssRules]
  } catch {
    // A cross-origin sheet hides its rules.
    console.warn(`[context] render left out the stylesheet ${sheet.href}`)
    return []
  }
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
          .then((path) => linkTag(path, resolvePreferences(sheet.media.mediaText, capturedMatches)))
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
   * Where a `position: fixed` element inside `element` is placed from once out of the top layer:
   * the padding box of the nearest ancestor, across shadow roots, that holds fixed descendants, or
   * the viewport.
   */
  const fixedOrigin = (element) => {
    for (
      let node = element.assignedSlot ?? element.parentElement ?? element.parentNode?.host;
      node;
      node = node.assignedSlot ?? node.parentElement ?? node.parentNode?.host
    ) {
      if (!holdsFixedDescendants(getComputedStyle(node))) continue
      const box = node.getBoundingClientRect()
      return { x: box.left + node.clientLeft, y: box.top + node.clientTop }
    }
    return { x: 0, y: 0 }
  }

  /**
   * Whether `element` holds an open popover it must show past its own edges, as a menu holds its
   * submenu: the top layer let it, but a render nests it inside `element`'s clip. Not when
   * `element` scrolls, which needs its clip.
   */
  const holdsOverflowingPopover = (element) =>
    element.scrollHeight <= element.clientHeight &&
    element.scrollWidth <= element.clientWidth &&
    element.querySelector('[popover]:popover-open') !== null

  /**
   * Inline styles that put a top-layer element (a modal dialog or a showing popover) where it
   * showed, on top: a render has no top layer, and its own rules may place it from its anchor.
   */
  const liftedStyle = (element, origin) => {
    const box = element.getBoundingClientRect()
    const display = getComputedStyle(element).display
    return [
      ...(holdsOverflowingPopover(element) ? ['overflow:visible'] : []),
      'position:fixed',
      'inset:auto',
      `left:${box.left - origin.x}px`,
      `top:${box.top - origin.y}px`,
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
  const backdrop = (element, origin) => {
    const style = getComputedStyle(element, '::backdrop')
    const background = style.background
    const filter = style.backdropFilter
    if (
      style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
      style.backgroundImage === 'none' &&
      filter === 'none'
    )
      return ''
    const rules = [
      'position:fixed',
      `left:${-origin.x}px`,
      `top:${-origin.y}px`,
      'width:100vw',
      'height:100vh',
      'z-index:2147483647',
      `background:${background}`,
      `backdrop-filter:${filter}`,
    ].join(';')
    return `<div data-glossa-backdrop${attribute('style', rules)}></div>`
  }

  /** A canvas's pixels as a PNG asset's path, or null when they can't be read. */
  const canvasSource = (canvas) => {
    try {
      const url = canvas.toDataURL('image/png')
      if (url === 'data:,') return null
      const png = Uint8Array.fromBase64(url.slice(url.indexOf(',') + 1))
      return assets.bytes(png, 'png').then((path) => `../${path}`)
    } catch {
      // A tainted canvas, or one handed to a worker, cannot be read.
      return null
    }
  }

  /**
   * The element that stands in for `node`, if a render replaces it, with the box `node` filled:
   * rules that matched `node` by its tag no longer match the stand-in.
   */
  const standIn = (node) => {
    const tag = STAND_INS[node.localName]
    if (!tag || node.namespaceURI !== HTML_NAMESPACE) return null
    const style = getComputedStyle(node)
    return {
      tag,
      box: STAND_IN_BOX.map((property) => `${property}:${style.getPropertyValue(property)}`).join(
        ';',
      ),
      src: tag === 'img' ? canvasSource(node) : null,
    }
  }

  const element = (node, out) => {
    const html = node.namespaceURI === HTML_NAMESPACE
    const name = node.localName
    if (DROPPED_ELEMENTS.has(name)) return
    const replaced = standIn(node)
    const tag = replaced?.tag ?? name
    const attributes = new Map()
    const styles = []
    for (const { name: key, value } of node.attributes) {
      const treatment = attributeTreatment(name, key, value)
      if (treatment === 'drop') continue
      if (treatment === 'link') attributes.set(key, '#')
      else if (treatment === 'inline') {
        // A stand-in loads nothing its original pointed at, such as an embedded document.
        if (!replaced)
          attributes.set(
            key,
            resource(name === 'img' && key === 'src' ? node.currentSrc || value : value),
          )
      } else if (key === 'style') styles.push(inlineCss(value, document.baseURI))
      else attributes.set(key, value)
    }
    if (replaced) {
      if (replaced.src) attributes.set('src', replaced.src)
      styles.push(replaced.box)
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
    if (isOpen(node)) {
      attributes.set(OPEN_ATTRIBUTE, '')
      // In the top layer: a modal dialog, or a showing popover.
      if (
        node.matches(':modal') ||
        (node.hasAttribute('popover') && node.matches(':popover-open'))
      ) {
        const origin = fixedOrigin(node)
        out.push(backdrop(node, origin))
        styles.push(liftedStyle(node, origin))
      }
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
    if (replaced) {
      // An `<img>` is void; a `<div>` stand-in closes empty.
      if (tag !== 'img') out.push(`</${tag}>`)
      return
    }
    if (html && VOID_ELEMENTS.has(name)) return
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
