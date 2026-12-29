// No scene metadata or saved selection is used by the detector.
// Coordinates are in the scaled bitmap until the output is normalized.
import type { Point, Quad } from './perspective'
type Line = { m: number; b: number; votes: number }
type Result = { corners: Quad; score: number }
const unit = (n: number) => Math.min(1, Math.max(0, n))
const len = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
function gradients(p: ImageData) {
  const { width: w, height: h, data } = p
  const raw = new Float32Array(w * h),
    y = new Float32Array(w * h)
  const gx = new Float32Array(w * h),
    gy = new Float32Array(w * h)
  for (let i = 0; i < raw.length; i++) {
    raw[i] = data[i * 4] * 0.27 + data[i * 4 + 1] * 0.62 + data[i * 4 + 2] * 0.11
  }
  for (let i = w; i < raw.length - w; i++) {
    y[i] = (raw[i] * 4 + raw[i - 1] + raw[i + 1] + raw[i - w] + raw[i + w]) / 8
  }
  for (let v = 2; v < h - 2; v++)
    for (let u = 2; u < w - 2; u++) {
      const i = v * w + u
      gx[i] = y[i + 1] - y[i - 1]
      gy[i] = y[i + w] - y[i - w]
    }
  return { gx, gy, y }
}

// An orientation-limited Hough transform, using a center intercept for stable peak selection.
function lines(w: number, h: number, gx: Float32Array, gy: Float32Array, vertical: boolean) {
  const length = vertical ? h : w,
    breadth = vertical ? w : h
  const N = 80,
    step = 1.4 / N,
    bins = breadth + 3
  const hist = new Float32Array(bins * (N + 1))
  const points: { s: number; t: number; weight: number; slope: number }[] = []
  for (let v = 2; v < h - 2; v++)
    for (let u = 2; u < w - 2; u++) {
      const i = v * w + u,
        norm = vertical ? gx[i] : gy[i],
        along = vertical ? gy[i] : gx[i]
      if (Math.abs(norm) < 16 || Math.abs(along) > Math.abs(norm) * 0.93) continue
      const prev = i - (vertical ? 1 : w),
        next = i + (vertical ? 1 : w),
        field = vertical ? gx : gy
      if (Math.abs(field[prev]) > Math.abs(norm) || Math.abs(field[next]) >= Math.abs(norm)) continue
      const slope = -along / norm,
        weight = Math.min(1, Math.abs(norm) / 65)
      const s = (vertical ? v : u) - length / 2,
        t = vertical ? u : v
      points.push({ s, t, weight, slope })
      const center = Math.round(slope / step + N / 2)
      for (let k = Math.max(0, center - 14); k <= Math.min(N, center + 14); k++) {
        const b = Math.round(t - (k - N / 2) * step * s)
        if (b >= 0 && b < breadth) hist[k * bins + b] += weight
      }
    }
  const peaks: Line[] = []
  for (let k = 0; k <= N; k++)
    for (let b = 1; b < breadth - 1; b++) {
      const i = k * bins + b,
        votes = hist[i] + 0.7 * (hist[i - 1] + hist[i + 1])
      if (votes < Math.max(8, length * 0.045) || hist[i] < hist[i - 1] || hist[i] < hist[i + 1]) continue
      peaks.push({ m: (k - N / 2) * step, b, votes })
    }
  peaks.sort((a, b) => b.votes - a.votes)
  const top: Line[] = []
  for (const candidate of peaks) {
    let { m, b, votes } = candidate
    if (top.some((l) => Math.abs(l.b - b) < 5 && Math.abs(l.m - m) < 0.065)) continue
    // Refine slopes using only the inlier pixels around this edge.
    for (let pass = 0; pass < 2; pass++) {
      let n = 0,
        s = 0,
        t = 0,
        ss = 0,
        st = 0
      for (const p of points) {
        const error = Math.abs(p.s * m + b - p.t)
        if (error > 2.2 || Math.abs(p.slope - m) > 0.32) continue
        const w = p.weight * (1 - error / 2.4)
        n += w
        s += p.s * w
        t += p.t * w
        ss += p.s * p.s * w
        st += p.s * p.t * w
      }
      if (n * ss - s * s < 1) break
      m = (n * st - s * t) / (n * ss - s * s)
      b = (t - s * m) / n
    }
    if (!top.some((l) => Math.abs(l.b - b) < 5 && Math.abs(l.m - m) < 0.06)) top.push({ m, b, votes })
    if (top.length === 13) break
  }
  return top
    .map((l) => ({ ...l, b: l.b - length * 0.5 * l.m }))
    .sort((a, b) => a.b + 0.5 * length * a.m - b.b - 0.5 * length * b.m)
}
function meet(row: Line, col: Line) {
  const x = (col.m * row.b + col.b) / (1 - col.m * row.m)
  return { x, y: row.m * x + row.b }
}
export function detect(p: ImageData): Result | null {
  const w = p.width,
    h = p.height
  if (Math.min(w, h) < 50) return null
  const { gx, gy, y } = gradients(p)
  const rows = lines(w, h, gx, gy, false),
    cols = lines(w, h, gx, gy, true)
  if (rows.length < 2 || cols.length < 2) return null
  function at(x: number, v: number) {
    return Math.max(0, Math.min(h - 1, Math.round(v))) * w + Math.max(0, Math.min(w - 1, Math.round(x)))
  }
  // Check finite segments, rather than assuming every intersection of two lines is a corner.
  function support(a: Point, b: Point) {
    const dx = b.x - a.x,
      dy = b.y - a.y,
      d = Math.hypot(dx, dy),
      nx = -dy / d,
      ny = dx / d
    let hits = 0,
      power = 0,
      positive = 0,
      gap = 0,
      longestGap = 0,
      breaks = 0
    const count = 34
    for (let k = 0; k < count; k++) {
      const f = (k + 0.5) / count,
        x = a.x + dx * f,
        v = a.y + dy * f
      let best = 0
      for (let o = -1; o <= 1; o++) {
        const i = at(x + nx * o, v + ny * o),
          across = gx[i] * nx + gy[i] * ny
        if (Math.abs(across) > Math.abs(best) && Math.abs(gx[i] * ny - gy[i] * nx) < Math.abs(across) * 0.8)
          best = across
      }
      if (Math.abs(best) >= 15) {
        gap = 0
        hits++
        if (best > 0) positive++
        power += Math.min(1, Math.abs(best) / 72)
      } else {
        longestGap = Math.max(longestGap, ++gap)
        // One bit for each run of four missing samples (31 possible starting positions).
        if (gap >= 4) breaks |= 1 << (k - 3)
      }
    }
    const score =
      hits < count * 0.51 || longestGap > count * 0.25
        ? 0
        : (0.44 * hits + 0.34 * power + 0.22 * Math.max(positive, hits - positive)) / count
    return { score, breaks }
  }
  // Many candidates share three of their four corners. Score each distinct segment once.
  const cache = new Map<number, ReturnType<typeof support>>()
  function segment(r: number, c: number, u: number, v: number) {
    const key = ((r * cols.length + c) * rows.length + u) * cols.length + v
    let score = cache.get(key)
    if (score === undefined) {
      score = support(pts[r][c], pts[u][v])
      cache.set(key, score)
    }
    return score
  }
  const candidates: Result[] = []
  const pts = rows.map((r) => cols.map((c) => meet(r, c)))
  for (let top = 0; top < rows.length; top++)
    for (let bottom = top + 1; bottom < rows.length; bottom++) {
      if (Math.abs(rows[top].m - rows[bottom].m) > 0.85) continue
      for (let left = 0; left < cols.length; left++)
        for (let right = left + 1; right < cols.length; right++) {
          if (Math.abs(cols[left].m - cols[right].m) > 0.8) continue
          const q: Quad = [pts[top][left], pts[top][right], pts[bottom][right], pts[bottom][left]]
          if (q.some((pt) => pt.x < 1 || pt.x > w - 2 || pt.y < 1 || pt.y > h - 2)) continue
          const widths = [len(q[0], q[1]), len(q[2], q[3])],
            heights = [len(q[1], q[2]), len(q[3], q[0])]
          const ratio = (widths[0] + widths[1]) / (heights[0] + heights[1])
          if (
            ratio < 0.74 ||
            ratio > 5.5 ||
            Math.min(...widths) < w * 0.24 ||
            Math.min(...heights) < h * 0.095
          )
            continue
          if (
            q.some((a, i) => {
              const b = q[(i + 1) % 4],
                c = q[(i + 2) % 4]
              return cross(a, b, c) < 0.54 * len(a, b) * len(b, c)
            })
          )
            continue
          const area = (cross(q[0], q[1], q[2]) + cross(q[2], q[3], q[0])) / (2 * w * h)
          if (area < 0.104) continue
          const segments = [
            segment(top, left, top, right),
            segment(top, right, bottom, right),
            segment(bottom, left, bottom, right),
            segment(top, left, bottom, left),
          ]
          // Reject a shared break in both long edges before considering an outer frame.
          // A seam between adjacent panels still has continuous rails at the top and bottom.
          if (segments[0].breaks & segments[2].breaks) continue
          const edges = segments.map((s) => s.score)
          const weakest = Math.min(...edges)
          if (weakest < 0.4) continue
          // Plausible board interiors have a dominant light or dark field. Writing and shadows can vary.
          const values: number[] = []
          for (let j = 1; j < 8; j++)
            for (let i = 1; i < 10; i++) {
              const u = i / 10,
                v = j / 8
              const pos = (key: 'x' | 'y') =>
                (1 - v) * ((1 - u) * q[0][key] + u * q[1][key]) + v * ((1 - u) * q[3][key] + u * q[2][key])
              values.push(y[at(pos('x'), pos('y'))])
            }
          values.sort((a, b) => a - b)
          const consistency = 1 - unit((values[54] - values[8] - 30) / 115)
          const surface = unit(Math.abs(values[31] - 128) / 75)
          // Avoid mistaking a bright projection or grid drawn inside a larger complete board for the board itself.
          const score =
            (0.4 * edges.reduce((a, b) => a + b)) / 4 +
            0.18 * weakest +
            0.24 * unit(Math.sqrt(area / 0.65)) +
            0.1 * consistency +
            0.08 * surface
          candidates.push({
            corners: q.map((v) => ({ x: (v.x + 0.5) / w, y: (v.y + 0.5) / h })) as Quad,
            score,
          })
        }
    }
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  if (!best || best.score < 0.67) return null
  const contains = (outer: Quad, inner: Quad) =>
    outer.every((a, i) => {
      const b = outer[(i + 1) % 4]
      return inner.every((p) => cross(a, b, p) >= -0.025 * len(a, b))
    })
  // A divider inside a continuous frame can be stronger than the real end of a board.
  // Require an entire common side and a well supported, wider enclosing outline.
  const span = (q: Quad) => len(q[0], q[1]) + len(q[3], q[2])
  let winner = best
  if (w > h) {
    for (const candidate of candidates) {
      if (candidate.score < 0.67 || best.score - candidate.score > 0.025) break
      const frame = candidate.corners,
        inner = best.corners
      if (span(frame) < span(inner) * 1.2 || span(frame) <= span(winner.corners)) continue
      const near = (i: number) => len(frame[i], inner[i]) < 0.035
      if (((near(0) && near(3)) || (near(1) && near(2))) && contains(frame, inner)) winner = candidate
    }
  }
  for (const candidate of candidates) {
    if (best.score - candidate.score >= 0.035) break
    if (candidate.corners.reduce((sum, p, i) => sum + len(p, winner.corners[i]), 0) <= 0.34) continue
    // Separate boards with similar scores are ambiguous.
    if (!contains(winner.corners, candidate.corners)) return null
  }
  return winner
}
