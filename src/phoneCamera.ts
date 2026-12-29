import { Capacitor, registerPlugin } from '@capacitor/core'
import { useEffect, useRef, useState } from 'react'
import { device } from './platform'
import { useBoard } from './board/useBoard'
import type { Sample } from './board/scan'

type Bounds = { x: number; y: number; width: number; height: number }
type Images = { preview: string; full: string; cropped?: boolean }
export type PhotoPair = { preview: Blob; full: Blob }
const camera = registerPlugin<{
  start(box: Bounds): Promise<{ smartCrop: boolean; revision: number }>
  stop(): Promise<void>
  layout(box: Bounds): Promise<{ revision: number }>
  zoom(options: { factor: number }): Promise<void>
  focus(point: { x: number; y: number }): Promise<void>
  sample(options: { pause: true } | { revision: number }): Promise<Sample>
  shoot(options?: { crop: true; corners: number[]; aspect: number; revision: number }): Promise<Images>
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
  const [available, setAvailable] = useState(false)
  const [revision, setRevision] = useState(0)
  const [appliedZoom, setAppliedZoom] = useState<number>()
  const board = useBoard(camera, enabled && available, ready && appliedZoom === factor, revision, factor)
  const [zoomFailure, setZoomFailure] = useState(false)
  useEffect(() => {
    const el = view.current
    if (!el || !enabled) return
    let generation = 0
    let frame = 0,
      settle = 0
    const bounds = () => {
      const { left: x, top: y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    }
    const draw = () => {
      cancelAnimationFrame(frame)
      const ticket = generation
      frame = requestAnimationFrame(() =>
        camera
          .layout(bounds())
          .then((result) => {
            if (result && ticket === generation) setRevision(result.revision)
          })
          .catch(() => {}),
      )
    }
    const rotated = () => {
      draw()
      clearTimeout(settle)
      settle = window.setTimeout(draw, 300)
    }
    const stop = () => {
      generation++
      clearTimeout(settle)
      cancelAnimationFrame(frame)
      setAppliedZoom(undefined)
      setReady(false)
      void camera.stop().catch(() => {})
    }
    const start = async () => {
      if (document.hidden) return stop()
      const ticket = ++generation
      setReady(false)
      try {
        const info = await camera.start(bounds())
        if (ticket !== generation) return
        setAvailable(info?.smartCrop === true)
        setRevision(info?.revision ?? 0)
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
    window.addEventListener('orientationchange', rotated)
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', start)
    void start()
    return () => {
      stop()
      document.body.classList.remove('phone-preview')
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', draw)
      window.removeEventListener('orientationchange', rotated)
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', start)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled || !ready) return
    let mounted = true
    setZoomFailure(false)
    camera
      .zoom({ factor })
      .then(() => {
        if (mounted) setAppliedZoom(factor)
      })
      .catch(() => {
        if (mounted) {
          setZoomFailure(true)
          setAppliedZoom(1)
        }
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
    board,
    focus: (x: number, y: number) => camera.focus({ x, y }),
    shoot: async (): Promise<PhotoPair> => {
      const region = board.selection()
      const { preview, full, cropped } = await camera.shoot(
        region
          ? {
              crop: true,
              revision: region.revision,
              aspect: region.aspect,
              corners: region.corners.flatMap((p) => [p.x, p.y]),
            }
          : undefined,
      )
      if (Boolean(region) !== (cropped === true)) throw Error('Crop confirmation missing')
      return { preview: jpeg(preview, 100000), full: jpeg(full, 2000000) }
    },
  }
}
