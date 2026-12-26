import { Capacitor, registerPlugin } from '@capacitor/core'
import { useEffect, useRef, useState } from 'react'
import { device } from './platform'

type Bounds = { x: number; y: number; width: number; height: number }
type Images = { preview: string; full: string }
export type PhotoPair = { preview: Blob; full: Blob }
const camera = registerPlugin<{
  start(box: Bounds): Promise<void>
  stop(): Promise<void>
  layout(box: Bounds): Promise<void>
  zoom(options: { factor: number }): Promise<void>
  focus(point: { x: number; y: number }): Promise<void>
  shoot(): Promise<Images>
}>('SnapCamera')

function jpeg(encoded: string, limit: number) {
  const bytes = atob(encoded)
  if (!bytes.startsWith('\xff\xd8') || bytes.length > limit) throw new Error('Invalid picture')
  const data = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i)
  return new Blob([data], { type: 'image/jpeg' })
}

export function usePhoneCamera(factor: number) {
  const view = useRef<HTMLDivElement>(null)
  const [enabled, setEnabled] = useState(
    () => device === 'iPhone' && Capacitor.isPluginAvailable('SnapCamera'),
  )
  const [ready, setReady] = useState(false)
  const [zoomFailure, setZoomFailure] = useState(false)
  useEffect(() => {
    const el = view.current
    if (!el || !enabled) return
    let generation = 0
    let frame = 0
    const bounds = () => {
      const { left: x, top: y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    }
    const draw = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => camera.layout(bounds()).catch(() => {}))
    }
    const stop = () => {
      generation++
      setReady(false)
      void camera.stop().catch(() => {})
    }
    const start = async () => {
      if (document.hidden) return stop()
      const ticket = ++generation
      setReady(false)
      try {
        await camera.start(bounds())
        if (ticket !== generation) return
        draw()
        setReady(true)
      } catch {
        if (ticket === generation) setEnabled(false)
      }
    }
    document.body.classList.add('phone-preview')
    const observer = new ResizeObserver(draw)
    observer.observe(el)
    window.addEventListener('resize', draw)
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', start)
    void start()
    return () => {
      stop()
      document.body.classList.remove('phone-preview')
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', draw)
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', start)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled || !ready) return
    let mounted = true
    setZoomFailure(false)
    camera.zoom({ factor }).catch(() => {
      if (mounted) setZoomFailure(true)
    })
    return () => {
      mounted = false
    }
  }, [factor, ready, enabled])

  return {
    view,
    enabled,
    ready,
    zoomFailure,
    focus: (x: number, y: number) => camera.focus({ x, y }),
    shoot: async (): Promise<PhotoPair> => {
      const { preview, full } = await camera.shoot()
      return { preview: jpeg(preview, 100000), full: jpeg(full, 2000000) }
    },
  }
}
