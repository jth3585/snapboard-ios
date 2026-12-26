import { useEffect, useCallback, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowRight,
  ArrowLeftRight,
  BookOpen,
  ChevronRight,
  MonitorSmartphone,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  Unlink,
  Wifi,
} from 'lucide-react'
import { Artwork } from './Artwork'
import { Header, Sheet } from './ui'
import { takeInvitation } from './invite'
import { Pairing } from './Pairing'
import {
  android,
  deviceLabel,
  clearJobs,
  erase,
  ios,
  Native,
  native,
  needsHost,
  relay,
  shelf,
  type Pair,
  type Role,
} from './platform'
import { APIError, request } from './api'
import Sender from './Sender'
import Gallery from './Gallery'
import 'pretendard/dist/web/variable/pretendardvariable.css'
import './style.css'

function Home({ choose }: { choose: (r: Role) => void }) {
  return (
    <main className="home">
      <div className="intro">
        <h1>이 기기로 무엇을 할까요?</h1>
        <p>스마트폰으로 찍고, 태블릿에 바로 붙여넣으세요.</p>
      </div>
      <div className="roles">
        {(['send', 'receive'] as const).map((role) => {
          const rx = role === 'receive'
          return (
            <button key={role} onClick={() => choose(role)} className={'role ' + role}>
              <div className="illustration">
                <Artwork receive={rx} />
              </div>
              <div className="description">
                <div>
                  <span className="tag">{rx ? '태블릿' : '스마트폰'}</span>
                  <h2>{rx ? '받기' : '촬영하기'}</h2>
                  <p>{rx ? '사진을 받아 자동으로 복사해요' : '사진을 찍어 태블릿으로 보내요'}</p>
                </div>
                <span className="arrow">
                  <ArrowRight size={23} strokeWidth={2.3} />
                </span>
              </div>
            </button>
          )
        })}
      </div>
      <p className="change-hint">
        <ArrowLeftRight size={16} />
        설정에서 언제든 역할을 변경할 수 있어요
      </p>
    </main>
  )
}
type Page = 'guide' | 'settings' | 'host' | 'unpair' | 'replace' | 'empty' | 'android' | 'ipad' | 'swap'
const guides = {
  guide: [
    '두 기기에서 시작하기',
    ['태블릿에서 ‘받기’ 선택', 'QR 코드와 6자리 연결 코드가 나타나요.'],
    ['스마트폰에서 ‘촬영하기’ 선택', '태블릿의 QR 코드를 스캔하거나 3분 안에 코드를 입력하세요.'],
    [
      '촬영하고 바로 붙여넣기',
      '셔터를 누르고 복사 완료가 뜨면 필기앱에서 붙여넣으세요. 이전 사진은 갤러리에서 탭하면 다시 복사돼요.',
    ],
  ],
  android: [
    '갤럭시탭 자동 수신',
    [
      '루틴 만들기',
      '설정 → 모드 및 루틴 → 루틴에서 +를 누르세요. 조건에서 ‘앱 실행’을 고르고 필기앱을 선택하세요.',
    ],
    [
      '수신 시작 연결',
      '동작에서 ‘앱을 열거나 앱 동작 바로 실행’을 선택하고 SnapBoard의 ‘수신 시작’을 고르세요.',
    ],
    [
      '수신 중지 확인',
      '루틴 종료 동작에 ‘수신 중지’를 지정할 수 있으면 선택하세요. 지원하지 않는 기기에서는 상시 알림 또는 앱 바로가기로 중지하세요.',
    ],
  ],
  ipad: [
    'iPad에서 함께 쓰기',
    ['필기앱 열기', '멀티태스킹 메뉴에서 분할 화면을 선택하거나 윈도우 모드로 전환하세요.'],
    [
      '옆에 SnapBoard 배치',
      'Dock에서 SnapBoard를 화면 가장자리로 끌어 놓으세요. 지원하는 버전에서는 Slide Over도 쓸 수 있어요.',
    ],
    [
      '창을 보이게 유지',
      '사진을 탭해 복사하거나 펜슬이나 손가락으로 필기앱에 끌어 놓으세요. 창을 닫았다면 다시 열어 누락된 사진을 받으세요.',
    ],
  ],
} as const
function storedPair(r: Role | null): Pair | undefined {
  return r ? JSON.parse(localStorage.getItem(r) || 'null') || undefined : undefined
}
function OpenInvitation({ qr, close }: { qr: string; close: () => void }) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const previous = storedPair('send')
  async function accept() {
    setBusy(true)
    setMessage('')
    try {
      if (!previous) {
        const pair = await request<Pair>('join', '', 'POST', { device: deviceLabel, qr })
        localStorage.setItem('send', JSON.stringify(pair))
      }
      localStorage.role = 'send'
      location.replace('/')
    } catch (e) {
      setMessage(
        e instanceof APIError && e.message === 'INVALID_CODE'
          ? '이미 사용했거나 만료된 코드예요. 태블릿에서 코드를 새로고침해 주세요.'
          : '연결하지 못했어요. 네트워크를 확인하고 다시 시도해 주세요.',
      )
      setBusy(false)
    }
  }
  return (
    <main className="pair-page invitation">
      <div className="pair-card">
        <img src="/logo.svg" alt="SnapBoard" width="52" height="52" />
        <h1>{previous ? '연결된 태블릿이 있어요' : '이 태블릿에 사진을 보낼까요?'}</h1>
        <p>
          {previous
            ? '기존 촬영 화면의 설정에서 ‘다른 기기 연결’을 선택하면 기기를 교체할 수 있어요.'
            : '내 태블릿의 QR을 직접 스캔했다면 연결하세요. 카메라 접근을 허용한 뒤 셔터를 누르면 사진이 전송돼요.'}
        </p>
        {!previous && <p className="caution">테스트용 서버예요. 개인정보가 없는 자료로 시험해 주세요.</p>}
        {message && <p role="alert">{message}</p>}
        <button className="primary" disabled={busy} onClick={accept}>
          {previous ? '기존 촬영 화면 열기' : busy ? '연결 중…' : '연결하고 촬영하기'}
        </button>
        <button className="link" disabled={busy} onClick={close}>
          취소
        </button>
      </div>
    </main>
  )
}
function App() {
  const [invitation, setInvitation] = useState(takeInvitation)
  useEffect(() => {
    const openQR = () => {
      const qr = takeInvitation()
      if (qr) setInvitation(qr)
    }
    window.addEventListener('hashchange', openQR)
    return () => window.removeEventListener('hashchange', openQR)
  }, [])
  const [role, setRole] = useState<Role | null>(localStorage.role || null)
  const [pair, setPair] = useState(() => storedPair(role))
  const [local, setLocal] = useState(false)
  const [page, setPage] = useState<Page>()
  const [days, setDays] = useState(Number(localStorage.days || 0))
  const [refresh, setRefresh] = useState(0)
  const [toast, setToast] = useState(''),
    [error, setError] = useState('')
  const [host, setHost] = useState(relay)
  const timer = useRef(0)
  const notify = useCallback((text: string) => {
    setToast(text)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(''), 2900)
  }, [])
  function open(p?: Page) {
    setError('')
    setPage(p)
  }
  function choose(next: Role | null) {
    if (next && needsHost) {
      open('host')
      return
    }
    setRole(next)
    setPair(storedPair(next))
    setLocal(false)
    if (next) localStorage.role = next
    else localStorage.removeItem('role')
    open()
  }
  const paired = useCallback(
    (next: Pair) => {
      if (!role) return
      localStorage.setItem(role, JSON.stringify(next))
      if (role === 'receive') localStorage.receiving = '1'
      setPair(next)
      notify('기기를 연결했어요')
    },
    [role, notify],
  )
  const forget = useCallback(() => {
    if (role) {
      if (role === 'send') clearJobs(storedPair(role)?.token || '').catch(() => {})
      if (android && role === 'receive')
        Native.configure({ token: '', url: relay, on: false, days: 0 }).catch(() => {})
      localStorage.removeItem(role)
    }
    setPair(undefined)
    setLocal(role === 'receive')
    setPage(undefined)
  }, [role])
  const revoked = useCallback(() => {
    forget()
    notify('연결이 해제됐어요. 다시 연결해 주세요.')
  }, [forget, notify])
  async function confirm() {
    try {
      if (page === 'empty') {
        for (const p of (await shelf()).items) if (!p.pending) await erase(p.id)
        setRefresh((n) => n + 1)
        notify('갤러리를 비웠어요')
      } else if (page === 'swap') {
        if (role === 'receive' && pair) {
          if (android) await Native.configure({ token: pair.token, url: relay, on: false, days })
          request('pause', pair.token, 'POST').catch(() => {})
          localStorage.receiving = '0'
        }
        choose(null)
      } else if (pair) {
        try {
          await request('pair', pair.token, 'DELETE')
        } catch (e) {
          if (!(e instanceof APIError && e.message === 'REVOKED')) throw e
        }
        forget()
        if (page === 'replace') setLocal(false)
        if (page === 'unpair') choose(null)
      }
      open()
    } catch {
      setError(
        page === 'empty'
          ? '삭제하지 못했어요. 다시 시도해 주세요.'
          : '연결을 확인한 뒤 다시 시도해 주세요.',
      )
    }
  }
  const back = () => open()
  const settings = () => open('settings')
  const guide = () => open('guide')
  const connected = { settings, notify, revoked, pair: pair || { token: '', peer: '' } }
  const connectedView = role && (pair || local)
  const g = page === 'guide' || page === 'android' || page === 'ipad' ? guides[page] : undefined
  const prompts = {
    unpair: [
      '연결을 해제할까요?',
      '서버의 미수신 사진과 이 연결의 전송 내역이 삭제돼요. 태블릿 갤러리 사진은 남아요.',
      '연결 해제',
    ],
    replace: [
      '기기를 교체할까요?',
      '기존 연결과 미수신 사진을 지우고 새로운 기기를 연결해요.',
      '기기 교체',
    ],
    empty: [
      '갤러리를 비울까요?',
      '이 기기에 받은 사진을 모두 삭제해요. 삭제한 사진은 복구할 수 없어요.',
      '전체 삭제',
    ],
    swap: [
      '기기 역할을 변경할까요?',
      '촬영 또는 수신을 중지하고 역할 선택 화면으로 돌아가요. 연결 정보와 갤러리는 유지돼요.',
      '역할 변경',
    ],
  }
  if (invitation)
    return <OpenInvitation key={invitation} qr={invitation} close={() => setInvitation(undefined)} />
  const prompt = page && page in prompts ? prompts[page as keyof typeof prompts] : undefined
  return (
    <>
      {!connectedView && (
        <Header settings={settings} guide={guide} back={role ? () => choose(null) : undefined} />
      )}
      {!role ? (
        <Home choose={choose} />
      ) : !connectedView ? (
        <Pairing role={role} done={paired} local={() => setLocal(true)} />
      ) : role === 'send' ? (
        <Sender {...connected} />
      ) : (
        <Gallery
          key={pair?.token || 'local'}
          {...connected}
          connect={() => setLocal(false)}
          days={days}
          refresh={refresh}
        />
      )}
      {g && (
        <Sheet title={g[0]} close={back}>
          {[g[1], g[2], g[3]].map(([title, desc], i) => (
            <div key={title} className="step">
              <b>{i + 1}</b>
              <div>
                <strong>{title}</strong>
                <p>{desc}</p>
              </div>
            </div>
          ))}
          {page === 'guide' && (
            <div className="note">
              <ShieldCheck size={20} />
              기본 사진첩에 저장하지 않아요. 수신 확인 뒤 서버 사진을 삭제해요. 미수신 사진은 24시간 후
              접근을 차단하고 다음 정리 작업에서 삭제해요. 테스트에는 민감한 자료를 피하세요.
            </div>
          )}
          {page === 'android' && android && (
            <>
              <button
                className="secondary"
                onClick={() =>
                  Native.open({ page: 'routines' }).catch(() =>
                    setError('설정에서 모드 및 루틴을 열어 주세요.'),
                  )
                }
              >
                모드 및 루틴 열기
              </button>
              <p>
                수신이 자주 끊기면 앱 정보 → 배터리 → 제한 없음으로 변경하세요. Android의 장시간 동기화
                제한은 별도로 적용돼요.
              </p>
              <button
                className="secondary"
                onClick={() =>
                  Native.open({ page: 'battery' }).catch(() => setError('설정에서 앱 정보를 열어 주세요.'))
                }
              >
                배터리 설정으로 이동
              </button>
              {error && <p role="alert">{error}</p>}
            </>
          )}
        </Sheet>
      )}
      {page === 'settings' && (
        <Sheet title="설정" close={back}>
          {role && (
            <>
              <h3>기기 관리</h3>
              <div className="setting">
                <span>현재 역할</span>
                <b>{role === 'send' ? '촬영하기' : '받기'}</b>
              </div>
              {pair && (
                <>
                  <div className="setting">
                    <span>연결한 기기</span>
                    <b>{pair.peer}</b>
                  </div>
                  <button className="setting" onClick={() => open('replace')}>
                    <RefreshCw />
                    다른 기기 연결
                    <ChevronRight />
                  </button>
                  <button className="setting" onClick={() => open('unpair')}>
                    <Unlink />
                    연결 해제
                    <ChevronRight />
                  </button>
                </>
              )}
              <button className="setting" onClick={() => open('swap')}>
                <ArrowLeftRight />
                역할 변경
                <ChevronRight />
              </button>
            </>
          )}
          {role === 'receive' && (
            <>
              <h3>갤러리 관리</h3>
              <label className="setting">
                자동 정리
                <select
                  value={days}
                  onChange={(e) => {
                    localStorage.days = e.target.value
                    setDays(Number(e.target.value))
                  }}
                >
                  <option value="0">안 함</option>
                  <option value="7">7일 후 삭제</option>
                  <option value="30">30일 후 삭제</option>
                </select>
              </label>
              <button className="setting danger" onClick={() => open('empty')}>
                <Trash2 />
                갤러리 전체 비우기
                <ChevronRight />
              </button>
            </>
          )}
          <h3>도움말</h3>
          <button className="setting" onClick={guide}>
            <BookOpen />
            사용 가이드
            <ChevronRight />
          </button>
          {!ios && (
            <button className="setting" onClick={() => open('android')}>
              <Settings />
              갤럭시탭 모드 및 루틴 (선택)
              <ChevronRight />
            </button>
          )}
          {!android && (
            <button className="setting" onClick={() => open('ipad')}>
              <MonitorSmartphone />
              iPad 멀티태스킹
              <ChevronRight />
            </button>
          )}
          {native && (
            <button className="setting" onClick={() => open('host')}>
              <Wifi />
              릴레이 서버 주소
              <ChevronRight />
            </button>
          )}
          <small className="version">{android ? 'SnapBoard Lab 1.0.3' : 'SnapBoard 1.0.5'}</small>
        </Sheet>
      )}
      {page === 'host' && (
        <Sheet title="릴레이 서버 연결" close={back}>
          <p>두 기기에 같은 SnapBoard HTTPS 서버 주소를 입력하세요. 신뢰할 수 있는 서버만 사용하세요.</p>
          <input
            type="url"
            placeholder="https://snap.example.com"
            value={host}
            onChange={(e) => setHost(e.target.value)}
          />
          {error && <p role="alert">{error}</p>}
          <button
            className="primary"
            onClick={() => {
              try {
                const parsed = new URL(host.trim())
                if (
                  parsed.protocol !== 'https:' ||
                  parsed.pathname !== '/' ||
                  parsed.username ||
                  parsed.password ||
                  parsed.search ||
                  parsed.hash
                )
                  throw Error()
                if (parsed.origin !== relay && (storedPair('send') || storedPair('receive'))) {
                  setError('서버 변경 전 두 역할의 연결을 먼저 해제하세요.')
                  return
                }
                localStorage.relay = parsed.origin
                location.reload()
              } catch {
                setError('올바른 HTTPS 주소를 입력하세요.')
              }
            }}
          >
            저장하기
          </button>
        </Sheet>
      )}
      {prompt && (
        <Sheet title={prompt[0]} close={settings}>
          <p>{prompt[1]}</p>
          {error && <p role="alert">{error}</p>}
          <div className="rail viewer-actions">
            <button className="secondary" onClick={settings}>
              취소
            </button>
            <button className={'primary ' + (page === 'swap' ? '' : 'destroy')} onClick={confirm}>
              {prompt[2]}
            </button>
          </div>
        </Sheet>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
