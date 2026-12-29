import Scanner from './scan.worker?worker&inline'
import type { Quad } from './perspective'

export type Sample = { jpeg: string; aspect: number }
export type Selection = { corners: Quad; aspect: number; revision: number }

// Exactly one scan at a time. End the worker as soon as the camera, mode or lock changes.
export function scanner() {
  let worker: Worker | null = null
  let cancel: (() => void) | null = null
  function fail() {
    worker?.terminate()
    worker = null
    cancel?.()
  }
  try {
    worker = new Scanner()
    worker.onerror = (e) => {
      e.preventDefault()
      fail()
    }
    worker.onmessageerror = fail
  } catch {
    /* Older WebKit can decline blob workers. */
  }
  let closed = false
  const surface = document.createElement('canvas')
  const ctx = surface.getContext('2d', { willReadFrequently: true })!
  async function read(sample: Sample): Promise<Quad | null> {
    const image = new Image()
    if (
      !Number.isFinite(sample.aspect) ||
      sample.aspect < 0.4 ||
      sample.aspect > 2.5 ||
      sample.jpeg.length > 400000
    )
      throw Error('Bad camera frame')
    image.src = 'data:image/jpeg;base64,' + sample.jpeg
    await image.decode()
    if (closed) return null
    const { naturalWidth: w, naturalHeight: h } = image
    if (Math.max(w, h) > 420 || Math.abs(w / h / sample.aspect - 1) > 0.025)
      throw Error('Bad frame dimensions')
    surface.width = w
    surface.height = h
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(0, 0, w, h)
    if (!worker) {
      const { detect } = await import('./detect')
      return closed ? null : (detect(pixels)?.corners ?? null)
    }
    return new Promise<Quad | null>((resolve, reject) => {
      const current = worker!
      const timer = window.setTimeout(fail, 1200)
      cancel = () => {
        clearTimeout(timer)
        cancel = null
        reject(Error('Scanner stopped'))
      }
      current.onmessage = (e) => {
        clearTimeout(timer)
        cancel = null
        resolve(e.data)
      }
      try {
        current.postMessage(pixels, [pixels.data.buffer])
      } catch {
        fail()
      }
    })
  }
  return {
    read,
    close() {
      closed = true
      fail()
      surface.width = surface.height = 0
    },
  }
}
