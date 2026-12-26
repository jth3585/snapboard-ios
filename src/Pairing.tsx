import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, RefreshCw, ScanLine, Timer } from 'lucide-react'
import QRCode from 'qrcode'
import { invitationURL, scanInvitation } from './invite'
import { android, deviceLabel as device, type Pair, type Role } from './platform'
import { APIError, request, useWatch, type State } from './api'
import { Status, useCamera } from './ui'

interface Invite {
  token: string
  code: string
  qr: string
  expires: number
}
type Paired = (pair: Pair) => void
function ReceiveCode({ done }: { done: Paired }) {
  const [invite, setInvite] = useState<Invite>()
  const [qr, setQR] = useState(''),
    [seconds, setSeconds] = useState(180),
    [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<Invite | undefined>(undefined)
  const complete = useRef(false)
  async function refresh() {
    setBusy(true)
    setError('')
    const previous = active.current
    setInvite(undefined)
    active.current = undefined
    try {
      if (previous) await request('pair', previous.token, 'DELETE').catch(() => {})
      const next = await request<Invite>('invite', '', 'POST', { device })
      if (complete.current) {
        await request('pair', next.token, 'DELETE')
        return
      }
      active.current = next
      setQR(
        await QRCode.toDataURL(invitationURL(next.qr), {
          margin: 4,
          width: 640,
          color: { dark: '#191933' },
        }),
      )
      setInvite(next)
      setSeconds(180)
    } catch {
      setError('연결 코드를 만들 수 없어요. 네트워크를 확인해 주세요.')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    refresh()
    return () => {
      if (!complete.current && active.current)
        request('pair', active.current.token, 'DELETE').catch(() => {})
      complete.current = true
    }
  }, [])
  useEffect(() => {
    if (!invite) return
    const end = Date.now() + 180000
    const timer = setInterval(
      () => setSeconds((t) => Math.max(0, Math.min(t, Math.ceil((end - Date.now()) / 1000)))),
      1000,
    )
    return () => clearInterval(timer)
  }, [invite])
  const receive = useCallback(
    async (s: State) => {
      if (s.paired && active.current) {
        complete.current = true
        done({ peer: s.peer, token: active.current.token })
      } else setError('')
    },
    [done],
  )
  const failure = useCallback((expired: boolean) => {
    if (expired) setSeconds(0)
    else setError('네트워크 연결을 복구하고 있어요.')
  }, [])
  useWatch(invite?.token || '', false, receive, failure)
  return (
    <>
      <div className="qr-box">
        {invite && seconds ? (
          <img src={qr} alt="페어링 QR 코드" />
        ) : (
          <RefreshCw size={42} className={busy ? 'spin' : ''} />
        )}
      </div>
      {invite && seconds > 0 ? (
        <>
          <div className="digits" aria-label="연결 코드">
            {invite.code}
          </div>
          <div className="rail center">
            <Status live>연결 대기 중</Status>
            <span className="time">
              <Timer size={15} />
              {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
            </span>
          </div>
        </>
      ) : seconds === 0 ? (
        <p>코드가 만료됐어요.</p>
      ) : null}
      {error && <p role="alert">{error}</p>}
      <button className="secondary" disabled={busy} onClick={refresh}>
        <RefreshCw size={17} />
        코드 새로고침
      </button>
    </>
  )
}
function Join({ done }: { done: Paired }) {
  const { video, ready, fallback } = useCamera()
  const [code, setCode] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const last = useRef('')
  const join = useCallback(
    async (data: { code: string } | { qr: string }) => {
      setBusy(true)
      setError('')
      try {
        const pair = await request<Pair>('join', '', 'POST', { device, ...data })
        done(pair)
      } catch (e) {
        setError(
          e instanceof APIError
            ? e.message === 'LIMIT'
              ? '요청이 많아요. 잠시 후 다시 시도해 주세요.'
              : '잘못되었거나 만료된 코드예요. 태블릿에서 다시 확인해 주세요.'
            : '서버에 연결할 수 없어요. 네트워크를 확인해 주세요.',
        )
      } finally {
        setBusy(false)
      }
    },
    [done],
  )
  useEffect(() => {
    if (!ready || busy) return
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    let stop = false
    let timer: number
    import('jsqr').then(({ default: read }) => {
      if (stop) return
      timer = window.setInterval(() => {
        const v = video.current
        if (!v?.videoWidth) return
        const d = Math.min(v.videoWidth, v.videoHeight)
        canvas.width = canvas.height = 480
        context.drawImage(v, (v.videoWidth - d) / 2, (v.videoHeight - d) / 2, d, d, 0, 0, 480, 480)
        const data = read(context.getImageData(0, 0, 480, 480).data, 480, 480, {
          inversionAttempts: 'dontInvert',
        })?.data
        if (!data) {
          last.current = ''
          return
        }
        if (data === last.current) return
        last.current = data
        const qr = scanInvitation(data)
        if (qr) join({ qr })
        else setError('SnapBoard에서 만든 QR 코드를 스캔해 주세요.')
      }, 240)
    })
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [ready, busy, join, video])
  return (
    <>
      <div className="scan">
        <video ref={video} playsInline muted autoPlay />
        {fallback || <ScanLine size={145} strokeWidth={0.45} />}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (code.length === 6 && !busy) join({ code })
        }}
      >
        <label htmlFor="code">또는 6자리 코드 입력</label>
        <input
          id="code"
          autoComplete="one-time-code"
          inputMode="numeric"
          placeholder="000000"
          value={code}
          onChange={(e) => {
            setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
            setError('')
          }}
        />
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={code.length !== 6 || busy}>
          {busy ? '연결 중…' : '연결하기'} <ArrowRight size={18} />
        </button>
      </form>
    </>
  )
}
export function Pairing({ role, done, local }: { role: Role; done: Paired; local: () => void }) {
  const rx = role === 'receive'
  return (
    <main className="pair-page">
      <div className="pair-card">
        <h1>{rx ? '스마트폰 연결하기' : '태블릿 연결하기'}</h1>
        <p>
          {rx
            ? android
              ? 'Lab 테스트는 아이폰 Safari의 개인정보 보호 브라우징에서 촬영 사이트를 열고 아래 6자리 코드를 입력하세요. 기존 연결은 유지돼요.'
              : '스마트폰 기본 카메라로 QR을 비추세요. 또는 ‘촬영하기’ 화면에 아래 6자리 코드를 입력하세요.'
            : '태블릿에서 ‘받기’를 선택한 뒤 화면에 나타난 QR 코드를 스캔하세요.'}
        </p>
        {rx ? <ReceiveCode done={done} /> : <Join done={done} />}
      </div>
      {rx && (
        <button className="link" onClick={local}>
          연결 없이 내 갤러리 보기 <ArrowRight size={16} />
        </button>
      )}
    </main>
  )
}
