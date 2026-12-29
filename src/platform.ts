import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { openDB } from 'idb'

export type Role = 'send' | 'receive'
export type Pair = { token: string; peer: string }
export type Photo = { id: string; at: number; seq: number; src: string; pending?: boolean }
export type Job = {
  id: string
  at: number
  ackMs?: number
  beforeSendMs?: number
  relayMs?: number
  preview: Blob
  full?: Blob
  token: string
  status: 'sending' | 'failed' | 'sent' | 'copied' | 'saved' | 'direct'
  error?: string
}
export type Shelf = {
  items: Photo[]
  running?: boolean
  pushState?: string
  lastWake?: number
  windowSeconds?: number
  online?: boolean
  revoked?: boolean
  issue?: string
}
type Rect = { id: string; x: number; y: number; width: number; height: number }
interface NativeBridge {
  addListener(
    name: 'changed',
    handler: (event?: { copiedId?: string }) => void,
  ): Promise<PluginListenerHandle>
  haptic(): Promise<void>
  configure(options: { token: string; url: string; on?: boolean; days: number }): Promise<void>
  gallery(): Promise<Shelf>
  erase(options: { id: string }): Promise<void>
  copy(options: { id: string }): Promise<void>
  store(options: { id: string; data: string; seq: number }): Promise<void>
  exportPhoto(options: { data: string }): Promise<void>
  direct(options: { data: string }): Promise<void>
  frames(options: { rects: Rect[] }): Promise<void>
  open(options: { page: string }): Promise<void>
  drag(options: { id: string }): Promise<void>
}
export const Native = registerPlugin<NativeBridge>('Snap')
export const android = Capacitor.getPlatform() === 'android'
export const ios = Capacitor.getPlatform() === 'ios'
export const device = android
  ? 'Android'
  : ios
    ? /iPad/.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
      ? 'iPad'
      : 'iPhone'
    : 'Web'
export const native = android || ios
// Optional, foreground-only feedback. Never hold up capture or delivery on a bridge call.
export function haptic() {
  if (!native || document.hidden) return
  try {
    if (localStorage.haptics !== '0') void Native.haptic().catch(() => {})
  } catch {
    // The optional native method may be unavailable on an older install.
  }
}
export const deviceLabel = !native && /iPhone/.test(navigator.userAgent) ? 'iPhone' : device
export const relay = native
  ? (localStorage.getItem('relay') || import.meta.env.VITE_RELAY_URL || '').replace(/\/$/, '')
  : ''
export const needsHost = native && !/^https:\/\/[^/]+$/.test(relay)
export const day = 86400000
const db = openDB('snapboard', 1, {
  upgrade(db) {
    for (const table of ['photos', 'jobs']) db.createObjectStore(table, { keyPath: 'id' })
  },
})
export async function updateJob(job: Job) {
  await (await db).put('jobs', job)
}
export async function recent(token: string) {
  const store = await db
  const jobs: Job[] = (await store.getAll('jobs'))
    .filter((j) => j.token === token)
    .sort((a, b) => b.at - a.at)
  const keep: Job[] = []
  for (const j of jobs) {
    if (Date.now() - j.at >= day || (keep.length >= 50 && !j.full)) await store.delete('jobs', j.id)
    else keep.push(j)
  }
  return keep
}
export async function discard(id: string) {
  await (await db).delete('jobs', id)
  release(id)
}
export async function clearJobs(token: string) {
  for (const j of await recent(token)) await discard(j.id)
}
export function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const f = new FileReader()
    f.onload = () => resolve(String(f.result).split(',')[1])
    f.onerror = () => reject(f.error)
    f.readAsDataURL(blob)
  })
}
const urls = new Map<string, string>()
export function previewURL(id: string, b: Blob) {
  if (!urls.has(id)) urls.set(id, URL.createObjectURL(b))
  return urls.get(id)!
}
export function release(id: string) {
  if (urls.has(id)) URL.revokeObjectURL(urls.get(id)!)
  urls.delete(id)
}
export async function shelf(): Promise<Shelf> {
  if (native) {
    const result = await Native.gallery()
    return { ...result, items: result.items.map((p) => ({ ...p, src: Capacitor.convertFileSrc(p.src) })) }
  }
  const data = await (await db).getAll('photos')
  return { items: data.map(({ id, at, seq, blob }) => ({ id, at, seq, src: previewURL(id, blob) })) }
}
export async function save(id: string, seq: number, blob: Blob) {
  if (ios) return Native.store({ id, seq, data: await base64(blob) })
  await (await db).put('photos', { id, seq, blob, at: Date.now() })
}
export async function erase(id: string) {
  if (native) await Native.erase({ id })
  else await (await db).delete('photos', id)
  release(id)
}
async function asPng(id: string) {
  const data = await (await db).get('photos', id)
  const bitmap = await createImageBitmap(data.blob)
  const c = document.createElement('canvas')
  c.width = bitmap.width
  c.height = bitmap.height
  c.getContext('2d')!.drawImage(bitmap, 0, 0)
  bitmap.close()
  return new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject()), 'image/png'))
}
export async function copy(id: string) {
  if (native) return Native.copy({ id })
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': asPng(id) })])
}
export async function exportPhoto(blob: Blob) {
  if (native) return Native.exportPhoto({ data: await base64(blob) })
  const link = document.createElement('a')
  link.download = 'SnapBoard-' + Date.now() + '.jpg'
  link.href = URL.createObjectURL(blob)
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 5000)
}
