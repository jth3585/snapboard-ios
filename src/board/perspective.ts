export type Point = { x: number; y: number }
export type Quad = [Point, Point, Point, Point]
export const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
export const valid = (q: Quad) =>
  q.every((a, i) => {
    const b = q[(i + 1) % 4],
      c = q[(i + 2) % 4]
    return (
      a.x >= 0 &&
      a.x <= 1 &&
      a.y >= 0 &&
      a.y <= 1 &&
      distance(a, b) > 0.07 &&
      (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > 0.008
    )
  })
