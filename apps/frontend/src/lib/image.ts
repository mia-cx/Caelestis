/**
 * Decode the image behind `url`, which this owns: an object URL is freed once it is decoded, since
 * the decoded image stays drawable. `cors` keeps a canvas it is drawn on untainted.
 */
export const loadImage = (url: string, { cors = false } = {}): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const free = () => {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url)
    }
    const image = new Image()
    if (cors) image.crossOrigin = 'anonymous'
    image.onload = () => {
      free()
      resolve(image)
    }
    image.onerror = () => {
      free()
      reject(new Error(`image failed to load: ${url}`))
    }
    image.src = url
  })
