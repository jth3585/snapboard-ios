import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  RefreshCw,
  Timer,
  Scan,
  CircleAlert,
  Tablet,
  Keyboard,
  LockKeyhole,
} from 'lucide-react'
import QRCode from 'qrcode'
import { invitationURL, scanInvitation, readRelayInvite, type RelayInvite } from './invite'
import { deviceLabel as device, needsHost, type Pair, type Role } from './platform'
import { APIError, request, useWatch, joinNewRelay, type State } from './api'
import { Status, useCamera } from './ui'

interface Invite {
  token: string
  code: string
  qr: string
  expires: number
}
type Paired = (pair: Pair, origin?: string) => void
type JoinProps = { done: Paired; manual: () => void; paused: boolean }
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
  const valid = invite && seconds > 0
  return (
    <div className="pair-card receive-code">
      <div className="pair-instructions">
        <h1>스마트폰 연결하기</h1>
        <p>
          스마트폰에서 SnapBoard를 열고
          <br />
          <strong>촬영하기</strong>를 눌러 QR 코드를 스캔하세요.
        </p>
      </div>
      <div className="qr-panel">
        <div className="qr-box">
          {valid ? (
            <img src={qr} alt="페어링 QR 코드" />
          ) : busy ? (
            <RefreshCw size={36} className="spin" aria-label="연결 코드 생성 중" />
          ) : (
            <CircleAlert size={40} />
          )}
        </div>
        {valid && (
          <div className="rail center">
            <Status live={!error}>{error ? '연결 확인 중' : '연결 대기 중'}</Status>
            <span className={'time' + (seconds <= 30 ? ' hurry' : '')} aria-label={seconds + '초 남음'}>
              <Timer size={15} />
              {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
            </span>
          </div>
        )}
      </div>
      <div className="pair-alternate">
        {valid && (
          <>
            <p>스마트폰에 입력할 코드</p>
            <div className="digits" aria-label="연결 코드">
              <span>{invite.code.slice(0, 3)}</span>
              <span>{invite.code.slice(3)}</span>
            </div>
          </>
        )}
        {!busy && seconds === 0 && !error && <p role="status">코드가 만료됐어요. 새 코드를 받아 주세요.</p>}
        {error && <p role="alert">{error}</p>}
        <button className="secondary" disabled={busy} onClick={refresh}>
          <RefreshCw size={17} />
          코드 새로고침
        </button>
      </div>
    </div>
  )
}
function Join({ done, manual, paused }: JoinProps) {
  const [candidate, setCandidate] = useState<RelayInvite>()
  const { video, ready, fallback } = useCamera(!paused && !candidate)
  const [code, setCode] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [typing, setTyping] = useState(false)
  const last = useRef('')
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  async function accept(invite: RelayInvite) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const pair = await joinNewRelay(invite, controller.signal)
      if (!controller.signal.aborted) done(pair, invite.origin)
    } catch (e) {
      if (controller.signal.aborted) return
      pending.current = undefined
      setBusy(false)
      if (e instanceof APIError && e.message === 'INVALID_CODE') {
        setCandidate(undefined)
        setError('이미 사용했거나 만료된 QR이에요. 태블릿에서 코드를 새로고침해 주세요.')
      } else if (e instanceof APIError && e.message === 'LIMIT') {
        setError('요청이 많아요. 잠시 후 다시 시도해 주세요.')
      } else if (e instanceof APIError && e.message === 'ALREADY_CONFIGURED') {
        setError('이미 설정된 기기예요. 설정에서 현재 연결을 확인해 주세요.')
      } else {
        setError('연결할 수 없어요. 네트워크와 서버 주소를 확인해 주세요.')
      }
    }
  }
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
    if (!ready || busy || candidate || paused || typing) return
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
        if (needsHost) {
          const invite = readRelayInvite(data)
          if (!invite) {
            setError('태블릿의 SnapBoard에서 발급한 QR 코드를 비춰 주세요.')
            return
          }
          setError('')
          setCandidate(invite)
          return
        }
        const qr = scanInvitation(data)
        if (qr) join({ qr })
        else setError('SnapBoard에서 만든 QR 코드를 스캔해 주세요.')
      }, 240)
    })
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [ready, busy, join, video, candidate, paused, typing])
  if (candidate)
    return (
      <div className="pair-card pair-confirm">
        <div className="pair-symbol">
          <Tablet size={30} />
        </div>
        <h1>이 태블릿에 연결할까요?</h1>
        <p>내 태블릿에서 직접 띄운 QR인지 확인해 주세요. 촬영한 사진은 아래 서버를 통해 전송돼요.</p>
        <div className="pair-server">
          <span>
            <LockKeyhole size={15} /> 전송 서버
          </span>
          <strong dir="ltr">{candidate.origin}</strong>
        </div>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy} onClick={() => accept(candidate)}>
          {busy ? '연결 중…' : '연결하고 촬영하기'} <ArrowRight size={18} />
        </button>
        <button
          className="link rescan"
          disabled={busy}
          onClick={() => {
            setCandidate(undefined)
            setError('')
            // Ignore this code until it leaves the camera frame.
          }}
        >
          다시 스캔
        </button>
      </div>
    )
  return (
    <div className="pair-card join-card">
      <h1>태블릿 연결하기</h1>
      <p>
        태블릿에서 <strong>받기</strong>를 선택한 뒤<br />
        QR 코드를 네 모서리 안에 맞춰 주세요.
      </p>
      <div className="scan">
        <video ref={video} playsInline muted autoPlay />
        {fallback || (
          <div aria-hidden="true" className="scan-target">
            <Scan strokeWidth={0.5} />
          </div>
        )}
      </div>
      {needsHost ? (
        <>
          {error && <p role="alert">{error}</p>}
          <button className="secondary manual-pair" onClick={manual}>
            <Keyboard size={19} /> 6자리 코드로 연결
          </button>
          <p className="manual-hint">코드로 연결할 때는 서버 주소가 필요해요.</p>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (code.length === 6 && !busy) join({ code })
          }}
        >
          <label htmlFor="code">또는 6자리 코드 입력</label>
          <input
            id="code"
            onFocus={() => setTyping(true)}
            onBlur={() => setTyping(false)}
            autoComplete="one-time-code"
            inputMode="numeric"
            placeholder="000 000"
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
      )}
    </div>
  )
}
export function Pairing({
  role,
  done,
  local,
  manual,
  paused,
}: JoinProps & { role: Role; local: () => void }) {
  const rx = role === 'receive'
  return (
    <main className={rx ? 'pair-page receiver' : 'pair-page'}>
      {rx ? <ReceiveCode done={done} /> : <Join done={done} manual={manual} paused={paused} />}
      {rx && (
        <button className="link" onClick={local}>
          연결 없이 내 갤러리 보기 <ArrowRight size={16} />
        </button>
      )}
    </main>
  )
}
