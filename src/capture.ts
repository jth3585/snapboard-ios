export function frame(source: HTMLVideoElement | ImageBitmap, zoom = 1) {
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.width
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.height
  const scale = Math.min(1920 / Math.max(w, h), 1)
  const target = document.createElement('canvas')
  target.width = Math.round(w * scale)
  target.height = Math.round(h * scale)
  const ctx = target.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, target.width, target.height)
  ctx.drawImage(
    source,
    (w * (1 - 1 / zoom)) / 2,
    (h * (1 - 1 / zoom)) / 2,
    w / zoom,
    h / zoom,
    0,
    0,
    target.width,
    target.height,
  )
  return target
}
function jpeg(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/jpeg', quality),
  )
}
export function thumb(canvas: HTMLCanvasElement) {
  const small = document.createElement('canvas')
  const scale = Math.min(1, 320 / Math.max(canvas.width, canvas.height))
  small.width = Math.round(canvas.width * scale)
  small.height = Math.round(canvas.height * scale)
  small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height)
  return jpeg(small, 0.7)
}
export async function compress(canvas: HTMLCanvasElement) {
  let b = await jpeg(canvas, 0.86)
  if (b.size > 950000) b = await jpeg(canvas, 0.72)
  if (b.size > 2000000) b = await jpeg(canvas, 0.57)
  return b
}

// Older WebKit releases support secure random bytes but not randomUUID.
export function photoId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(
    bytes,
    (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + n.toString(16).padStart(2, '0'),
  ).join('')
}
