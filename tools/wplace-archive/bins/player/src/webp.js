// The browser's WebP decoder (WebCodecs' ImageDecoder), which the decode workers use for lossy
// keyframes: native libwebp, 1.4–1.8× as fast as image-webp in wasm. It isn't exact: the browser
// premultiplies and un-premultiplies alpha, so a translucent pixel's colour can come back up to
// 31/255 off. Alpha, and opaque pixels, come back exact.

/** @type {Promise<boolean> | undefined} */
let supported

/** Whether this browser decodes WebP with ImageDecoder and copies its frames out as RGBA. */
async function probe() {
  if (!('ImageDecoder' in globalThis) || !(await ImageDecoder.isTypeSupported('image/webp'))) {
    return false
  }
  // `copyTo` converts to RGBA only since Chrome 127; before, it ignored `format` and copied a
  // frame's own BGRA, swapping red and blue. The pixel is opaque: converting premultiplies.
  try {
    const frame = new VideoFrame(new Uint8Array([1, 2, 3, 255]), {
      format: 'BGRA',
      codedWidth: 1,
      codedHeight: 1,
      timestamp: 0,
    })
    const pixel = new Uint8Array(4)
    await frame.copyTo(pixel, { format: 'RGBA' })
    frame.close()
    return pixel[0] === 3
  } catch {
    return false
  }
}

/**
 * A WebP image's pixels as RGBA with straight alpha, or `undefined` where the browser can't
 * decode it, for the caller to decode itself. Support is probed once per worker.
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array | undefined>}
 */
export async function decodeWebp(bytes) {
  supported ??= probe()
  if (!(await supported)) return undefined
  const decoder = new ImageDecoder({
    data: bytes,
    type: 'image/webp',
    colorSpaceConversion: 'none',
  })
  try {
    const { image } = await decoder.decode()
    const rgba = new Uint8Array(image.allocationSize({ format: 'RGBA' }))
    await image.copyTo(rgba, { format: 'RGBA' })
    image.close()
    return rgba
  } catch {
    return undefined
  } finally {
    decoder.close()
  }
}
