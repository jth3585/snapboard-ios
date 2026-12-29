import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Clipboard, Trash2, X, Minus, Plus, ImageOff } from 'lucide-react'
import type { Photo } from './platform'
import { Dialog } from './ui'
import { usePhotoZoom } from './usePhotoZoom'
import './viewer.css'

const clock = new Intl.DateTimeFormat('ko-KR', {
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
export function PhotoTime({ at, newest = false }: { at: number; newest?: boolean }) {
  const date = new Date(at),
    today = new Date()
  const label =
    date.toDateString() === today.toDateString()
      ? '오늘'
      : (date.getFullYear() !== today.getFullYear() ? date.getFullYear() + '.' : '') +
        (date.getMonth() + 1) +
        '.' +
        date.getDate()
  return (
    <time dateTime={date.toISOString()}>
      <span className={label === '오늘' ? 'same-day' : undefined}>
        {newest && <b className="newest">최신</b>}
        {label}
      </span>{' '}
      {clock.format(date)}
    </time>
  )
}

type Props = {
  photos: Photo[]
  index: number
  select: (photo: Photo) => void
  close: () => void
  copy: (id: string) => Promise<void>
  remove: (photo: Photo) => Promise<void>
}
export function PhotoViewer({ photos, index, select, close, copy, remove }: Props) {
  const photo = photos[index]
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [direction, setDirection] = useState<'left' | 'right'>()
  const locked = confirm || busy
  const strip = useRef<HTMLDivElement>(null)
  const chosen = useRef<HTMLButtonElement>(null)
  const jump = (to: number) => {
    if (locked || !photos[to] || index === to) return
    setDirection(to > index ? 'left' : 'right')
    select(photos[to])
  }
  const zoom = usePhotoZoom(photo.id, locked, (delta) => jump(index + delta))
  const scaleLabel = Number(zoom.scale.toFixed(2)) + '×'
  const dismiss = () => {
    if (busy) return
    if (confirm) setConfirm(false)
    else close()
  }
  // Keep a bounded set of originals mounted even for long sessions.
  const first = Math.max(0, Math.min(index - 5, photos.length - 11))
  useEffect(() => {
    const track = strip.current,
      button = chosen.current
    if (!track || !button) return
    const center = () => {
      track.scrollLeft = button.offsetLeft - (track.clientWidth - button.offsetWidth) / 2
    }
    center()
    const observer = new ResizeObserver(center)
    observer.observe(track)
    return () => observer.disconnect()
  }, [index, photo.id, photos.length, confirm])
  useEffect(() => {
    if (locked) return
    function key(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      switch (e.key) {
        case 'ArrowLeft':
          jump(index - 1)
          break
        case 'ArrowRight':
          jump(index + 1)
          break
        case '+':
        case '=':
          zoom.enlarge()
          break
        case '-':
          zoom.reduce()
          break
        case '0':
          zoom.reset()
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <Dialog title="사진 보기" close={dismiss} className="lightbox">
      <div className="lightbox-layout">
        <header className="viewer-nav">
          <button className="viewer-close" aria-label="닫기" disabled={busy} onClick={dismiss}>
            <X size={23} />
          </button>
          <div className="viewer-sequence">
            <button aria-label="이전 사진" disabled={locked || index === 0} onClick={() => jump(index - 1)}>
              <ChevronLeft size={21} />
            </button>
            <div aria-live="polite" aria-atomic="true">
              <PhotoTime at={photo.at} />
              <b>
                {index + 1} / {photos.length}
              </b>
            </div>
            <button
              aria-label="다음 사진"
              disabled={locked || index === photos.length - 1}
              onClick={() => jump(index + 1)}
            >
              <ChevronRight size={21} />
            </button>
          </div>
          <button className="viewer-trash" disabled={locked} onClick={() => setConfirm(true)}>
            <Trash2 size={17} />
            <span>삭제</span>
          </button>
        </header>
        <div className="viewer-image" ref={zoom.stage} {...zoom.events} data-zoomed={zoom.scale > 1}>
          <div key={photo.id} className="full" data-slide={direction}>
            <img
              ref={zoom.image}
              style={zoom.style}
              alt="수신 사진 확대"
              draggable={false}
              src={photo.src}
              onError={zoom.error}
            />
          </div>
          {zoom.unavailable && (
            <div className="missing-image" role="status">
              <ImageOff />
              사진을 열 수 없어요
            </div>
          )}
        </div>
        {confirm ? (
          <div className="viewer-confirm">
            <p role="alert">이 사진을 갤러리에서 삭제할까요?</p>
            <div>
              <button disabled={busy} onClick={() => setConfirm(false)}>
                취소
              </button>
              <button
                className="delete-photo"
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  void remove(photo)
                }}
              >
                사진 삭제
              </button>
            </div>
          </div>
        ) : (
          <footer className="viewer-tools">
            <div className="zoom-controls" role="group" aria-label="확대 배율">
              <button aria-label="축소" disabled={busy || !zoom.canReduce} onClick={zoom.reduce}>
                <Minus size={19} />
              </button>
              <button aria-label="화면에 맞추기" disabled={busy || !zoom.canReduce} onClick={zoom.reset}>
                {scaleLabel}
              </button>
              <button aria-label="확대" disabled={busy || !zoom.canEnlarge} onClick={zoom.enlarge}>
                <Plus size={19} />
              </button>
            </div>
            {photos.length > 1 && (
              <div className="filmstrip" ref={strip} role="group" aria-label="주변 사진">
                {photos.slice(first, first + 11).map((item, i) => {
                  const active = item.id === photo.id
                  return (
                    <button
                      key={item.id}
                      disabled={busy}
                      ref={active ? chosen : undefined}
                      aria-current={active ? 'true' : undefined}
                      aria-label={first + i + 1 + '번째 사진'}
                      onClick={() => jump(first + i)}
                    >
                      <img src={item.src} alt="" draggable={false} />
                    </button>
                  )
                })}
              </div>
            )}
            <button
              className="viewer-copy"
              disabled={busy || zoom.unavailable}
              onClick={() => {
                setBusy(true)
                void copy(photo.id)
              }}
            >
              <Clipboard size={17} />
              {zoom.scale > 1 ? '전체 복사' : '복사하기'}
            </button>
          </footer>
        )}
      </div>
    </Dialog>
  )
}
