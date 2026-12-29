import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, Expand, Images, LoaderCircle, Settings, Unplug } from 'lucide-react'
import {
  android,
  copy,
  day,
  erase,
  haptic,
  ios,
  Native,
  previewURL,
  relay,
  release,
  save,
  shelf,
  type Photo,
} from './platform'
import { download, request, useWatch, type State } from './api'
import { useTransient } from './feedback'
import { PhotoViewer, PhotoTime } from './PhotoViewer'
import { Brand, Status, Toggle, type Connected } from './ui'

function GridIcon({ size }: { size: 2 | 3 }) {
  const stride = 18 / size
  return (
    <svg aria-hidden="true" className="grid-icon" width="20" height="20" viewBox="0 0 20 20">
      {Array.from({ length: size * size }, (_, index) => (
        <rect
          key={index}
          rx=".7"
          width={stride - 2.2}
          height={stride - 2.2}
          x={2.1 + (index % size) * stride}
          y={2.1 + Math.floor(index / size) * stride}
        />
      ))}
    </svg>
  )
}
type Props = Connected & { days: number; connect: () => void; refresh: number }
export default function Gallery({ pair, settings, notify, revoked, days, connect, refresh }: Props) {
  const { token } = pair
  const [on, setOn] = useState(Boolean(token) && localStorage.receiving !== '0')
  const [push, setPush] = useState({ mode: '', lastWake: 0, seconds: 0 })
  const [online, setOnline] = useState(false)
  const [items, setItems] = useState<Photo[]>([])
  const [view, setView] = useState<Photo>()
  const [large, setLarge] = useState(localStorage.gallerySize === 'large')
  const [details, setDetails] = useState(false)
  const photos = view ? items.filter((p) => !p.pending) : []
  const index = photos.findIndex((p) => p.id === view?.id)
  useEffect(() => {
    if (view && index < 0) setView(undefined)
  }, [view, index])
  const [marked, show] = useTransient<string>(2000)
  const [issue, setIssue] = useState('')
  // Pin the first tile while browsing older rows. Prepending a partial row
  // would otherwise move every tap target sideways, even with scroll anchoring.
  const [head, setHead] = useState<string>()
  const first = items[0]?.id
  const ahead = head
    ? Math.max(
        0,
        items.findIndex((p) => p.id === head),
      )
    : 0
  useEffect(() => {
    function onScroll() {
      if (window.scrollY < 60) setHead(undefined)
      else if (window.scrollY > 190) setHead((prev) => prev ?? first)
    }
    if (head && !items.some((p) => p.id === head)) setHead(undefined)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [first, head, items])
  function revealNewest() {
    setHead(undefined)
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  }
  const pending = useRef(new Map<string, Photo>())
  const previous = useRef('')
  const reload = useCallback(
    async (clean = false) => {
      const data = await shelf()
      if (android) {
        if (data.revoked && token) {
          revoked()
          return
        }
        setPush({
          mode: data.pushState || '',
          lastWake: data.lastWake || 0,
          seconds: data.windowSeconds || 0,
        })
        setOn(!!data.running)
        setOnline(!!data.online)
        setIssue(data.issue || '')
      }
      const list: Photo[] = []
      for (const p of data.items) {
        if (clean && days && !p.pending && Date.now() - p.at >= days * day) await erase(p.id)
        else list.push(p)
      }
      const combined = [...list, ...pending.current.values()].sort((a, b) => b.seq - a.seq || b.at - a.at)
      const fingerprint = combined.map((p) => p.id + Number(!!p.pending)).join()
      if (previous.current !== fingerprint) {
        previous.current = fingerprint
        setItems(combined)
      }
      return list
    },
    [days, revoked, token],
  )
  useEffect(() => {
    let interval: number
    let active = true
    const update = () => {
      if (active && !document.hidden) reload().catch(() => setIssue('갤러리를 확인해 주세요.'))
    }
    const listener = android
      ? Native.addListener('changed', (event) => {
          if (event?.copiedId) {
            if (active && !document.hidden) show(event.copiedId)
          } else update()
        })
      : undefined
    document.addEventListener('visibilitychange', update)
    const run = async () => {
      if (android && token) await Native.configure({ token, url: relay, days })
      await reload(true)
      if (active)
        interval = window.setInterval(
          () => {
            if (!document.hidden) reload(!android).catch(() => setIssue('저장소를 확인해 주세요.'))
          },
          android ? 5000 : 60000,
        )
    }
    run().catch(() => setIssue('갤러리를 열 수 없어요. 저장 공간과 권한을 확인해 주세요.'))
    return () => {
      active = false
      clearInterval(interval)
      listener?.then((l) => l.remove())
      document.removeEventListener('visibilitychange', update)
    }
  }, [reload, refresh, token, days, show])
  useEffect(() => {
    if (!ios) return
    function update() {
      const rects = view
        ? []
        : Array.from(document.querySelectorAll<HTMLElement>('[data-photo]')).flatMap((node) => {
            const { x, y, width, height } = node.getBoundingClientRect()
            return y + height > 0 && y < innerHeight
              ? [{ id: node.dataset.photo!, x, y, width, height }]
              : []
          })
      Native.frames({ rects })
    }
    const observer = new ResizeObserver(update)
    const stream = document.querySelector('.stream')
    if (stream) observer.observe(stream)
    update()
    window.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      Native.frames({ rects: [] })
    }
  }, [items, view, large, on, issue, ahead])
  const receive = useCallback(
    async (s: State, signal: AbortSignal) => {
      setOnline(true)
      setIssue('')
      const rows = s.items || []
      const present = new Set((await shelf()).items.map((p) => p.id))
      for (const [id] of pending.current) {
        if (!rows.some((p) => p.id === id)) {
          pending.current.delete(id)
          release('thumb' + id)
        }
      }
      for (const row of rows) {
        if (signal.aborted) return
        if (!present.has(row.id) && !pending.current.has(row.id) && !row.ready) {
          const b = await download(token, row, 'preview', signal)
          if (signal.aborted) return
          pending.current.set(row.id, {
            id: row.id,
            seq: row.seq,
            pending: true,
            at: Date.now(),
            src: previewURL('thumb' + row.id, b),
          })
        }
      }
      await reload()
      for (const row of rows) {
        if (signal.aborted) return
        if (!row.ready) continue
        let copied = false
        if (!present.has(row.id)) {
          const b = await download(token, row, 'full', signal)
          if (signal.aborted) return
          try {
            await save(row.id, row.seq, b)
          } catch (e) {
            setIssue('저장 공간을 확인해 주세요. 사진을 다시 받을게요.')
            throw e
          }
          pending.current.delete(row.id)
          release('thumb' + row.id)
          await reload()
          if (row.copy && !signal.aborted && !document.hidden) {
            try {
              await copy(row.id)
              copied = true
              show(row.id)
              notify('클립보드에 복사했어요')
            } catch {
              notify('사진을 저장했어요. 탭해서 복사해 주세요.')
            }
          }
        }
        await request('ack/' + row.id, token, 'POST', { copied }, signal)
      }
    },
    [token, reload, show, notify],
  )
  const failed = useCallback(
    (lost: boolean) => {
      if (lost) revoked()
      else setOnline(false)
    },
    [revoked],
  )
  useWatch(on && !android ? token : '', true, receive, failed)
  async function toggle() {
    if (!token) {
      connect()
      return
    }
    try {
      if (android) await Native.configure({ token, url: relay, on: !on, days })
      localStorage.receiving = on ? '0' : '1'
      if (on) request('pause', token, 'POST').catch(() => {})
      setOn(!on)
      setOnline(false)
    } catch {
      notify('수신 설정을 변경하지 못했어요.')
    }
  }
  async function manual(id: string) {
    try {
      await copy(id)
      haptic()
      setView(undefined)
      show(id)
      notify('클립보드에 복사했어요')
    } catch {
      setView(undefined)
      notify('복사 권한을 확인하거나 사진을 끌어 놓으세요.')
    }
  }
  async function remove(p: Photo) {
    try {
      await erase(p.id)
      await reload()
      setView(undefined)
      notify('사진을 삭제했어요')
    } catch {
      setView(undefined)
      notify('삭제하지 못했어요. 다시 시도해 주세요.')
    }
  }
  const sleeping = android && on && push.mode === 'standby'
  const fallback: Record<string, string> = {
    unconfigured: '서버에 Firebase 연결이 필요해요. 지금은 실시간으로만 받아요.',
    permission: '절전 대기를 사용하려면 이 앱의 사진 도착 알림을 허용하세요.',
    unavailable: '푸시 연결을 확인하지 못해 실시간 수신을 유지해요.',
  }
  const summary = sleeping
    ? '푸시 수신 준비 완료'
    : !online
      ? '서버 연결 중'
      : push.seconds > 0 && !fallback[push.mode]
        ? '실시간 수신 · ' + Math.ceil(push.seconds / 60) + '분 남음'
        : '실시간 수신'
  const pushDetails = sleeping
    ? '사진이 도착하면 실시간 수신을 시작해요.'
    : fallback[push.mode] ||
      (push.seconds > 0
        ? '마지막 사진을 받은 뒤 10분 동안 연결을 유지해요.'
        : '푸시 등록 상태를 확인하고 있어요.')
  const dragTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => clearTimeout(dragTimer.current), [])
  return (
    <main className="gallery">
      <header className="gallery-top">
        <div className="rail">
          <Brand />
          <div className="rail actions">
            <button className="peer" onClick={token ? settings : connect}>
              <Status live={(online || sleeping) && on}>
                {!token
                  ? '기기 연결'
                  : !on
                    ? '수신 중지'
                    : sleeping
                      ? '절전 대기'
                      : online
                        ? pair.peer + ' 연결됨'
                        : '연결 중…'}
              </Status>
            </button>
            {android && token && on && (
              <div className="push-info">
                <button aria-expanded={details} aria-label="수신 정보" onClick={() => setDetails(!details)}>
                  <span>{summary} </span>
                  <ChevronDown size={16} />
                </button>
              </div>
            )}
            <Toggle label="수신" on={on} change={toggle} />
            <button className="icon" aria-label="설정" onClick={settings}>
              <Settings size={21} />
            </button>
          </div>
        </div>
        {android && token && on && (details || fallback[push.mode]) && (
          <aside className="push-summary">
            <div>
              <p className="compact-info">{summary}</p>
              <p>{pushDetails}</p>
              {details && push.lastWake > 0 && (
                <small>최근 푸시 {new Date(push.lastWake).toLocaleTimeString('ko')}</small>
              )}
            </div>
            <div className="push-actions">
              <button
                className="secondary"
                onClick={async () => {
                  try {
                    await Native.configure({ token, url: relay, on: true, days })
                    await reload()
                    notify('새 사진을 확인하고 있어요.')
                  } catch {
                    notify('수신을 다시 시작할 수 없어요.')
                  }
                }}
              >
                지금 확인
              </button>
            </div>
          </aside>
        )}
      </header>
      {ahead > 0 && !view && (
        <div className="arrival">
          <button onClick={revealNewest} aria-live="polite">
            <ArrowUp size={16} />새 사진 {ahead}장
          </button>
        </div>
      )}
      <section className="stream">
        <div className="rail stream-title">
          <h1>
            갤러리 <em>{items.length}</em>
          </h1>
          {items.length > 0 && (
            <div className="rail gallery-tools">
              <p className="hint">사진을 탭해 복사 · 시간을 탭해 확대</p>
              <div className="density" role="group" aria-label="사진 크기">
                <button
                  aria-label="크게 보기"
                  aria-pressed={large}
                  onClick={() => {
                    localStorage.gallerySize = 'large'
                    setLarge(true)
                  }}
                >
                  <GridIcon size={2} />
                </button>
                <button
                  aria-label="작게 보기"
                  aria-pressed={!large}
                  onClick={() => {
                    localStorage.gallerySize = 'small'
                    setLarge(false)
                  }}
                >
                  <GridIcon size={3} />
                </button>
              </div>
            </div>
          )}
        </div>
        {issue && <p role="alert">{issue}</p>}
        {!items.length ? (
          <div className="empty">
            <div className="empty-icon">{on ? <Images size={44} /> : <Unplug size={40} />}</div>
            <h2>
              {!token
                ? '스마트폰을 연결해 주세요'
                : on
                  ? '첫 사진을 기다리고 있어요'
                  : '수신을 잠시 멈췄어요'}
            </h2>
            <p>
              {on
                ? '스마트폰으로 사진을 찍으면 여기에 나타나요.'
                : '사진을 받으려면 ' + (token ? '수신을 켜세요.' : '기기를 연결하세요.')}
            </p>
            {!on && (
              <button className="primary" onClick={toggle}>
                {token ? '수신 켜기' : '기기 연결하기'}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className={'grid ' + (large ? 'large' : 'small')}>
              {items.slice(ahead).map((p, i) => (
                <article key={p.id} className={'tile ' + (marked === p.id ? 'marked' : '')}>
                  <button
                    className="photo"
                    disabled={p.pending}
                    data-photo={p.pending ? undefined : p.id}
                    aria-label={p.pending ? '사진 수신 중' : '사진 복사'}
                    onClick={() => manual(p.id)}
                    onPointerDown={(event) => {
                      clearTimeout(dragTimer.current)
                      if (android && !p.pending && event.isPrimary)
                        dragTimer.current = window.setTimeout(
                          () => Native.drag({ id: p.id }).catch(() => notify('사진을 탭해 복사하세요.')),
                          500,
                        )
                    }}
                    onPointerLeave={() => clearTimeout(dragTimer.current)}
                    onPointerUp={() => clearTimeout(dragTimer.current)}
                    onPointerCancel={() => clearTimeout(dragTimer.current)}
                    onContextMenu={(e) => {
                      if (android || ios) e.preventDefault()
                    }}
                  >
                    <img
                      draggable={!p.pending && !android && !ios}
                      loading="lazy"
                      src={p.src}
                      alt="수신 사진"
                    />
                    {p.pending ? (
                      <span className="pending">
                        <LoaderCircle className="spin" size={16} />
                        수신 중
                      </span>
                    ) : marked === p.id ? (
                      <span className="pending">
                        <Check size={16} />
                        복사됨
                      </span>
                    ) : null}
                  </button>
                  <div className="rail caption">
                    {p.pending ? (
                      <PhotoTime at={p.at} />
                    ) : (
                      <button aria-label="확대 보기" onClick={() => setView(p)}>
                        <PhotoTime at={p.at} newest={i === 0 && ahead === 0} />
                        <Expand size={16} />
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>
      {index >= 0 && (
        <PhotoViewer
          photos={photos}
          index={index}
          select={setView}
          close={() => setView(undefined)}
          copy={manual}
          remove={remove}
        />
      )}
    </main>
  )
}
