import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { Lock, LockOpen, RotateCcw, PencilLine } from 'lucide-react'
import type { Board } from './useBoard'
import type { Point } from './perspective'
const names = ['왼쪽 위', '오른쪽 위', '오른쪽 아래', '왼쪽 아래']
type Gesture = { index: number; id: number; x: number; y: number; anchor: Point }

export function BoardGuide({ board: b, view }: { board: Board; view: RefObject<HTMLDivElement | null> }) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const grab = useRef<Gesture | null>(null)
  useLayoutEffect(() => {
    const el = view.current
    if (!el) return
    const read = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    read()
    const listener = new ResizeObserver(read)
    listener.observe(el)
    return () => listener.disconnect()
  }, [view])
  useLayoutEffect(() => {
    grab.current = null
  }, [b.active, b.revision, b.enabled, b.zoom, b.locked])
  // The native layer uses resizeAspect. Handles are relative to the visible pixels, not the black bars.
  const width = Math.min(size.width, size.height * b.aspect)
  const height = b.aspect ? width / b.aspect : 0
  function down(e: PointerEvent<HTMLButtonElement>, index: number, anchor: Point) {
    e.stopPropagation()
    if (!e.isPrimary || e.button !== 0 || !b.freeze()) return
    e.currentTarget.setPointerCapture(e.pointerId)
    grab.current = { index, anchor, id: e.pointerId, x: e.clientX, y: e.clientY }
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const point = grab.current
    if (!point || point.id !== e.pointerId || !width || !height) return
    b.adjust(point.index, {
      x: point.anchor.x + (e.clientX - point.x) / width,
      y: point.anchor.y + (e.clientY - point.y) / height,
    })
  }
  const cancel = () => {
    grab.current = null
  }
  const corners = b.quad?.map((p) => p.x * 100 + ',' + p.y * 100).join(' ')
  const message =
    b.state === 'unavailable'
      ? '미리보기를 확인할 수 없어요. 일반 촬영을 선택하세요'
      : b.state === 'missing'
        ? '네 모서리가 보이도록 맞추세요'
        : '영역을 찾는 중…'
  if (!b.enabled || !b.active) return null
  return (
    <>
      {b.quad && width > 0 && height > 0 ? (
        <div className="board-guide" style={{ width, height }} data-locked={b.locked}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path d={'M0 0H100V100H0Z M' + corners + 'Z'} fillRule="evenodd" fill="#06070257" />
            <polygon
              points={corners}
              fill="none"
              stroke={b.locked ? '#ff7947' : 'white'}
              strokeWidth={1.8}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {!b.locked &&
            b.quad.map((point, i) => (
              <button
                key={i}
                aria-label={names[i] + ' 모서리'}
                className="board-grip"
                style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }}
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => down(e, i, point)}
                onPointerMove={move}
                onPointerUp={cancel}
                onPointerCancel={cancel}
                onLostPointerCapture={cancel}
                onKeyDown={(e) => {
                  const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
                  const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
                  if ((dx || dy) && b.freeze()) {
                    e.preventDefault()
                    b.adjust(i, { x: point.x + dx * 0.004, y: point.y + dy * 0.004 })
                  }
                }}
              />
            ))}
        </div>
      ) : (
        <span className="board-message" role="status">
          {message}
        </span>
      )}
    </>
  )
}

export function BoardModes({ board: b }: { board: Board }) {
  return (
    <div className="board-strip">
      <div className="board-modes" role="group" aria-label="촬영 방식">
        <button aria-pressed={b.mode === 'auto'} onClick={() => b.setMode('auto')}>
          자동 크롭
        </button>
        <button aria-pressed={b.mode === 'original'} onClick={() => b.setMode('original')}>
          일반 촬영
        </button>
      </div>
      {b.enabled && b.active && (
        <div className="board-actions">
          {b.manual && !b.locked && (
            <button aria-label="다시 감지" onClick={b.retry}>
              <RotateCcw size={17} />
            </button>
          )}
          {b.quad ? (
            <button aria-pressed={b.locked} onClick={b.toggle}>
              {b.locked ? (
                <>
                  <LockOpen size={15} />
                  고정 해제
                </>
              ) : (
                <>
                  <Lock size={15} />
                  영역 고정
                </>
              )}
            </button>
          ) : b.aspect > 0 && b.state === 'missing' ? (
            <button onClick={b.select}>
              <PencilLine size={15} />
              직접 지정
            </button>
          ) : null}
        </div>
      )}
    </div>
  )
}
