import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, BookOpen, Settings, X, CameraOff, RotateCw } from 'lucide-react'
import { type Pair } from './platform'

export type Connected = {
  pair: Pair
  settings: () => void
  notify: (message: string) => void
  revoked: () => void
}
export function Brand() {
  return (
    <div className="brand">
      <img src="/logo.svg" alt="" />
      <span>SnapBoard</span>
    </div>
  )
}
export function Header({
  guide,
  settings,
  back,
}: {
  guide: () => void
  settings: () => void
  back?: () => void
}) {
  return (
    <header className="mainbar">
      <div className="rail">
        {back ? (
          <button className="back" onClick={back}>
            <ArrowLeft size={20} /> 역할 선택
          </button>
        ) : (
          <Brand />
        )}
        <div className="rail actions">
          <button className="help" aria-label="사용 가이드" onClick={guide}>
            <BookOpen size={17} />
            <span>사용 가이드</span>
          </button>
          <button className="icon" aria-label="설정" onClick={settings}>
            <Settings size={21} />
          </button>
        </div>
      </div>
    </header>
  )
}
type DialogProps = { title: string; children: ReactNode; close: () => void; className?: string }
export function Dialog({ title, children, close, className = '' }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
    const node = ref.current
    return () => node?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={className}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      {children}
    </dialog>
  )
}
export function Sheet({ title, children, close, className }: DialogProps) {
  return (
    <Dialog title={title} close={close} className={className}>
      <div className="dialog-inner">
        <div className="rail sheet-top">
          <h2>{title}</h2>
          <button className="icon" aria-label="닫기" onClick={close}>
            <X size={22} />
          </button>
        </div>
        {children}
      </div>
    </Dialog>
  )
}
export function Toggle({ on, change, label }: { on: boolean; change: () => void; label: string }) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={change}
    >
      <span />
    </button>
  )
}
export function Status({ live, children }: { live: boolean; children: ReactNode }) {
  return (
    <span className={'status ' + (live ? 'live' : '')}>
      <i />
      {children}
    </span>
  )
}
export function useCamera(enabled = true) {
  const video = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState(false)
  const [attempt, retry] = useState(0)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let current: MediaStream | undefined,
      session = 0
    const stop = () => {
      session++
      current?.getTracks().forEach((t) => t.stop())
      setReady(false)
    }
    const start = async () => {
      stop()
      setError(false)
      if (document.hidden) return
      const id = session
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
          audio: false,
        })
        if (id !== session || !video.current) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        current = stream
        stream.getVideoTracks()[0]?.addEventListener(
          'ended',
          () => {
            if (id === session) {
              setReady(false)
              setError(true)
            }
          },
          { once: true },
        )
        video.current.srcObject = stream
        await video.current.play()
        if (id === session) setReady(true)
      } catch {
        if (id === session) setError(true)
      }
    }
    start()
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) start()
    }
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', show)
    document.addEventListener('visibilitychange', start)
    return () => {
      stop()
      window.removeEventListener('pageshow', show)
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', start)
    }
  }, [attempt, enabled])
  const fallback = error ? (
    <div className="camera-error">
      <CameraOff size={30} />
      <b>카메라를 열 수 없어요</b>
      <span>카메라 권한과 연결을 확인해 주세요.</span>
      <button onClick={() => retry(attempt + 1)}>
        <RotateCw size={15} /> 다시 시도
      </button>
    </div>
  ) : null
  return { video, ready, fallback }
}
