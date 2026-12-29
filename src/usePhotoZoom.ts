import { useLayoutEffect, useRef, useState, type Touch, type HTMLAttributes } from 'react'

type Point = { x: number; y: number }
type Transform = Point & { scale: number }
const fit = { scale: 1, x: 0, y: 0 }
const MAX = 6
const steps = [1, 1.5, 2, 3, 4, 6]
const point = (e: { clientX: number; clientY: number }) => ({ x: e.clientX, y: e.clientY })
const delta = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const clamp = (x: number, range: number) => Math.max(-range, Math.min(range, x))
type Gesture = { anchor: Point; initial: Transform; distance: number; single: boolean; moved: boolean }

// Only the image moves. Pan limits are based on the fitted bitmap, excluding letterboxing.
export function usePhotoZoom(id: string, locked: boolean, step: (direction: number) => void) {
  const stage = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const current = useRef<Transform>(fit)
  const [transform, setTransform] = useState<Transform>(fit)
  const drag = useRef<Gesture | null>(null)
  const lastTap = useRef<{ point: Point; at: number } | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const update = (value: Transform) => {
    current.current = value
    setTransform(value)
  }
  function centering() {
    const rect = stage.current!.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }
  function change(scale: number, from?: Point, to?: Point, initial = current.current) {
    const img = image.current,
      box = stage.current
    if (!img?.naturalWidth || !img.naturalHeight || !box || locked) return
    const w = box.clientWidth,
      h = box.clientHeight
    const size = Math.min(w / img.naturalWidth, h / img.naturalHeight)
    const center = centering()
    const a = from || center,
      b = to || a
    const z = Math.min(MAX, Math.max(1, scale))
    const k = z / initial.scale
    update(
      z === 1
        ? fit
        : {
            scale: z,
            x: clamp(
              b.x - center.x - (a.x - center.x - initial.x) * k,
              Math.max(0, (size * img.naturalWidth * z - w) / 2),
            ),
            y: clamp(
              b.y - center.y - (a.y - center.y - initial.y) * k,
              Math.max(0, (size * img.naturalHeight * z - h) / 2),
            ),
          },
    )
  }
  useLayoutEffect(() => {
    const reset = () => {
      update(fit)
      drag.current = null
      lastTap.current = null
    }
    reset()
    setUnavailable(false)
    let w = 0,
      h = 0
    const observer = new ResizeObserver(([e]) => {
      const rect = e.contentRect
      if (w && h && (w !== rect.width || h !== rect.height)) reset()
      w = rect.width
      h = rect.height
    })
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [id])
  useLayoutEffect(() => {
    drag.current = null
    lastTap.current = null
  }, [locked])
  function begin(a: Point, b?: Point, single = !b) {
    if (locked) return
    if (!single) lastTap.current = null
    drag.current = {
      anchor: b ? midpoint(a, b) : a,
      initial: current.current,
      distance: b ? Math.max(1, delta(a, b)) : 0,
      single,
      moved: false,
    }
  }
  function move(a: Point, b?: Point) {
    const g = drag.current
    if (!g || locked) return
    const dest = b ? midpoint(a, b) : a
    if (delta(g.anchor, dest) > 7 || b) g.moved = true
    const scale = g.initial.scale * (b && g.distance ? delta(a, b) / g.distance : 1)
    if (scale > 1 || g.distance) change(scale, g.anchor, dest, g.initial)
  }
  function finish(p: Point, isTouch: boolean) {
    const g = drag.current
    drag.current = null
    if (!g?.single || locked) return
    const dx = p.x - g.anchor.x,
      dy = p.y - g.anchor.y
    if (g.initial.scale === 1 && Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      lastTap.current = null
      step(dx < 0 ? 1 : -1)
      return
    }
    if (!isTouch || g.moved || delta(p, g.anchor) > 10) {
      lastTap.current = null
      return
    }
    const tap = lastTap.current,
      at = performance.now()
    if (tap && at - tap.at < 310 && delta(tap.point, p) < 30) {
      change(current.current.scale > 1 ? 1 : 2.5, p)
      lastTap.current = null
    } else lastTap.current = { point: p, at }
  }
  const cancel = () => {
    drag.current = null
    lastTap.current = null
  }
  const second = (t: Touch | undefined) => (t ? point(t) : undefined)
  const events: HTMLAttributes<HTMLDivElement> = {
    onTouchStart: (e) => begin(point(e.touches[0]), second(e.touches[1])),
    onTouchMove: (e) => move(point(e.touches[0]), second(e.touches[1])),
    onTouchEnd: (e) => {
      if (e.touches.length) begin(point(e.touches[0]), second(e.touches[1]), false)
      else finish(point(e.changedTouches[0]), true)
    },
    onTouchCancel: cancel,
    onPointerDown: (e) => {
      if (e.pointerType === 'touch' || e.button !== 0 || locked) return
      e.currentTarget.setPointerCapture(e.pointerId)
      begin(point(e))
    },
    onPointerMove: (e) => {
      if (e.pointerType !== 'touch' && e.buttons === 1) move(point(e))
    },
    onPointerUp: (e) => {
      if (e.pointerType !== 'touch' && e.button === 0) finish(point(e), false)
    },
    onPointerCancel: (e) => {
      if (e.pointerType !== 'touch') cancel()
    },
    onDoubleClick: (e) => {
      if (
        (e.nativeEvent as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } })
          .sourceCapabilities?.firesTouchEvents
      )
        return
      change(current.current.scale > 1 ? 1 : 2.5, point(e))
    },
    onContextMenu: (e) => e.preventDefault(),
  }
  const { scale, x, y } = transform
  return {
    stage,
    image,
    events,
    unavailable,
    error: () => setUnavailable(true),
    scale,
    style: { transform: `translate3d(${x}px,${y}px,0) scale(${scale})` },
    reset: () => change(1),
    canEnlarge: scale < MAX && !unavailable,
    canReduce: scale > 1,
    enlarge: () => change(steps.find((s) => s > current.current.scale) ?? MAX),
    reduce: () => change(steps.filter((s) => s < current.current.scale).pop() ?? 1),
  }
}
