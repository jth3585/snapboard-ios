import { useLayoutEffect, useRef, useState } from 'react'
import { scanner, type Sample, type Selection } from './scan'
import { valid, distance, type Point, type Quad } from './perspective'

type BoardCamera = { sample(options: { pause: true } | { revision: number }): Promise<Sample> }
type Choice = 'auto' | 'original'
type State = 'searching' | 'missing' | 'unavailable' | 'found'
const clamp = (n: number) => Math.max(0, Math.min(1, n))
function stable(prev: Quad | null, now: Quad): Quad {
  if (!prev) return now
  const shift = Math.max(...now.map((p, i) => distance(p, prev[i])))
  if (shift < 0.007) return prev
  if (shift > 0.04) return now
  const next = now.map(({ x, y }, i) => ({
    x: 0.6 * x + 0.4 * prev[i].x,
    y: 0.6 * y + 0.4 * prev[i].y,
  })) as Quad
  return valid(next) ? next : now
}
export function useBoard(
  camera: BoardCamera,
  available: boolean,
  active: boolean,
  revision: number,
  zoom: number,
) {
  const [mode, setMode] = useState<Choice>('auto')
  const [state, setState] = useState<State>('searching')
  const [aspect, setAspect] = useState(0)
  const [quad, setQuad] = useState<Quad | null>(null)
  const [manual, setManual] = useState(false)
  const [locked, setLocked] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const epoch = useRef(0)
  const until = useRef(0)
  const enabled = available && mode === 'auto'
  const clear = () => {
    setQuad(null)
    setManual(false)
    setLocked(false)
    setAspect(0)
    setState('searching')
    until.current = 0
  }
  useLayoutEffect(() => {
    clear()
  }, [enabled, active, revision, zoom, attempt])
  const scanning = enabled && active && !manual && !locked
  useLayoutEffect(() => {
    epoch.current++
    if (!scanning) return
    const ticket = epoch.current
    const engine = scanner()
    let timer = 0,
      expiry = 0
    let prior: Quad | null = null
    let misses = 0
    const invalidate = (why: State) => {
      prior = null
      until.current = 0
      setQuad(null)
      setState(why)
    }
    async function tick() {
      if (ticket !== epoch.current || document.hidden) return
      const begin = performance.now()
      try {
        const sample = await camera.sample({ revision })
        if (ticket !== epoch.current) return
        const points = await engine.read(sample)
        if (ticket !== epoch.current) return
        setAspect(sample.aspect)
        if (points && valid(points) && performance.now() - begin < 1000) {
          prior = stable(prior, points)
          until.current = performance.now() + 1050
          setQuad(prior)
          setState('found')
          misses = 0
          clearTimeout(expiry)
          expiry = window.setTimeout(() => {
            if (ticket === epoch.current) invalidate('missing')
          }, 1050)
        } else {
          misses++
          invalidate('missing')
        }
      } catch {
        if (ticket !== epoch.current) return
        misses++
        invalidate('unavailable')
      }
      if (ticket === epoch.current) {
        const period = misses > 6 ? 650 : 290
        timer = window.setTimeout(tick, Math.max(90, period - (performance.now() - begin)))
      }
    }
    void tick()
    return () => {
      epoch.current++
      clearTimeout(timer)
      clearTimeout(expiry)
      engine.close()
      void camera.sample({ pause: true }).catch(() => {})
    }
  }, [camera, scanning, revision, zoom, attempt])
  // Freeze the last verified corners before accepting a pointer gesture or a lock.
  function freeze() {
    if (!quad || (!manual && performance.now() > until.current)) return false
    setManual(true)
    return true
  }
  function adjust(index: number, point: Point) {
    if (locked) return
    setQuad((previous) => {
      if (!previous) return previous
      const next = previous.slice() as Quad
      next[index] = { x: clamp(point.x), y: clamp(point.y) }
      return valid(next) ? next : previous
    })
  }
  const retry = () => {
    clear()
    setAttempt((i) => i + 1)
  }
  const select = () => {
    if (!enabled || !active || !aspect) return
    setManual(true)
    setState('found')
    setQuad([
      { x: 0.1, y: 0.2 },
      { x: 0.9, y: 0.2 },
      { x: 0.9, y: 0.8 },
      { x: 0.1, y: 0.8 },
    ])
  }
  const toggle = () => {
    if (locked) retry()
    else if (freeze()) setLocked(true)
  }
  const canShoot = !enabled || Boolean(active && quad && aspect && valid(quad))
  function selection(): Selection | null {
    if (!enabled) return null
    if (!active || !quad || !aspect || !valid(quad) || (!manual && performance.now() > until.current))
      throw Error('No current selection')
    const result = { corners: quad, aspect, revision }
    if (manual && !locked) retry()
    return result
  }
  return {
    mode,
    setMode,
    enabled,
    available,
    active,
    revision,
    zoom,
    state,
    aspect,
    quad,
    manual,
    locked,
    adjust,
    freeze,
    select,
    toggle,
    retry,
    canShoot,
    selection,
  }
}
export type Board = ReturnType<typeof useBoard>
