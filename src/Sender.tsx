import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Check, History, ImagePlus, RefreshCw, Settings, SlidersHorizontal } from 'lucide-react'
import { APIError, request, useWatch, type State } from './api'
import {
  Native,
  device,
  base64,
  exportPhoto,
  native,
  previewURL,
  recent,
  updateJob,
  discard,
  release,
  day,
  type Job,
} from './platform'
import { Sheet, Status, Toggle, useCamera, type Connected } from './ui'
import { frame, thumb, compress, photoId } from './capture'
import { usePhoneCamera, type PhotoPair } from './phoneCamera'

const labels = {
  sending: '전송 중…',
  sent: '전송 완료 · 수신 대기',
  failed: '전송 실패',
  copied: '태블릿 클립보드 복사됨',
  saved: '태블릿 갤러리에 저장됨',
  direct: 'iPhone 클립보드에 복사됨',
}
const seconds = (ms: number) => (ms / 1000).toFixed(1) + '초'
export default function Sender({ pair, settings, revoked, notify }: Connected) {
  const { token } = pair
  const [zoom, setZoom] = useState(1),
    [focus, setFocus] = useState<{ x: number; y: number }>()
  const phone = usePhoneCamera(zoom)
  const { video, ready: webReady, fallback } = useCamera(!phone.enabled)
  const ready = phone.enabled ? phone.ready : webReady
  const outstanding = useRef(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (phone.zoomFailure) {
      setZoom(1)
      notify('줌을 조절할 수 없어요.')
    }
  }, [phone.zoomFailure, notify])
  const [standby, setStandby] = useState(false)
  const [online, setOnline] = useState<boolean>(),
    [offline, setOffline] = useState(false)
  const [menu, setMenu] = useState<'recent' | 'options'>()
  const [album, setAlbum] = useState(localStorage.album === '1')
  const canUseHandoff = device === 'iPhone' && pair.peer === 'iPad'
  const [direct, setDirect] = useState(canUseHandoff && localStorage.direct === '1')
  const [jobs, setJobs] = useState<Job[]>([])
  const [loadedToken, setLoadedToken] = useState('')
  const [flash, setFlash] = useState(false)
  const [aspect, setAspect] = useState(0.75)
  const picker = useRef<HTMLInputElement>(null)
  const all = useRef(new Map<string, Job>())
  const chain = useRef(Promise.resolve())
  const uploading = useRef(new Set<Promise<void>>())
  const mounted = useRef(true)

  const trim = useCallback(() => {
    const sorted = [...all.current.values()].sort((a, b) => b.at - a.at)
    const visible: Job[] = []
    for (const job of sorted) {
      if (Date.now() - job.at >= day || (!job.full && visible.length >= 50)) {
        all.current.delete(job.id)
        discard(job.id).catch(() => {})
      } else visible.push(job)
    }
    setJobs(visible)
  }, [])
  const record = useCallback(
    async (j: Job) => {
      if (!mounted.current) return
      const prev = all.current.get(j.id)
      if (prev && ['copied', 'saved'].includes(prev.status)) {
        // A retry can discover an ACK before the state stream carries its timing.
        if (prev.relayMs !== undefined || j.relayMs === undefined) return
        j = { ...prev, relayMs: j.relayMs }
      } else if (j.status === 'saved' || j.status === 'copied') {
        j.ackMs = Math.max(0, Date.now() - j.at)
      }
      all.current.set(j.id, j)
      trim()
      if (all.current.has(j.id)) await updateJob(j)
    },
    [trim],
  )
  const send = useCallback(
    async (j: Job, started?: Promise<unknown>) => {
      if (!j.full || !mounted.current || Date.now() - j.at >= day) return
      try {
        await record({ ...j, status: 'sending', error: undefined })
        const base = 'photo/' + j.id
        const preview = started || request(base + '/preview?delayed', token, 'PUT', j.preview)
        const body = (parallel: boolean) =>
          request<{ receipt?: 'saved' | 'copied' }>(
            base + '/full' + (parallel ? '?parallel' : ''),
            token,
            'PUT',
            j.full,
          )
        // The relay commits a full image only after its preview. Older relays may require a serial retry.
        const full = body(true).catch(async (error) => {
          if (!(error instanceof APIError && error.message === 'PREVIEW_FIRST')) throw error
          await preview
          return body(false)
        })
        const [small, large] = await Promise.allSettled([preview, full])
        if (large.status === 'rejected') throw small.status === 'rejected' ? small.reason : large.reason
        const r = large.value
        await record({ ...j, status: r.receipt || 'sent', full: undefined, error: undefined })
      } catch (e) {
        await record({
          ...j,
          status: 'failed',
          error:
            e instanceof APIError && e.message === 'INBOX_FULL'
              ? '수신 대기함이 가득 찼어요.'
              : '네트워크를 확인해 주세요.',
        })
      }
    },
    [record, token],
  )
  const retry = useCallback(
    (j: Job) => {
      chain.current = chain.current
        .then(async () => {
          await Promise.all(uploading.current)
          await send(j)
        })
        .catch(() => notify('전송 내역을 저장할 공간이 부족해요.'))
    },
    [send, notify],
  )
  useEffect(() => {
    mounted.current = true
    let active = true
    recent(token)
      .then((data) => {
        if (!active) return
        for (const j of [...data].reverse()) {
          if (all.current.has(j.id)) continue
          all.current.set(j.id, j)
          if (j.full && ['failed', 'sending'].includes(j.status)) retry(j)
        }
        trim()
      })
      .catch(() => notify('전송 내역을 열지 못했어요.'))
      .finally(() => {
        if (active) setLoadedToken(token)
      })
    const resume = () => {
      trim()
      for (const j of [...all.current.values()].sort((a, b) => a.at - b.at))
        if (j.status === 'failed') retry(j)
    }
    const cleanup = setInterval(trim, 60000)
    window.addEventListener('online', resume)
    return () => {
      active = false
      mounted.current = false
      window.removeEventListener('online', resume)
      clearInterval(cleanup)
      for (const j of all.current.values()) release(j.id)
    }
  }, [token, retry, trim, notify])
  const onState = useCallback(
    async (s: State) => {
      setOnline(s.online)
      setStandby(!!s.standby)
      setOffline(false)
      // Stamp a whole batch when observed. IndexedDB writes for an older photo
      // must not add time to another photo in the same response.
      await Promise.all(
        (s.receipts || []).map(({ id, receipt, relayMs }) => {
          const job = all.current.get(id)
          if (job)
            return record({ ...job, status: receipt, full: undefined, relayMs: relayMs ?? undefined })
        }),
      )
    },
    [record],
  )
  const onError = useCallback(
    (lost: boolean) => {
      if (lost) revoked()
      else setOffline(true)
    },
    [revoked],
  )
  useWatch(direct || loadedToken !== token ? '' : token, false, onState, onError)
  function trigger() {
    if (!ready || outstanding.current >= 3) return
    if (phone.enabled) {
      // Start exposure now, then place the result onto the ordered upload chain.
      // Catch immediately even if an earlier frame is still being uploaded.
      take(phone.shoot().catch(() => null))
    } else if (video.current) {
      take(frame(video.current, zoom))
    }
  }
  function take(source: HTMLCanvasElement | Promise<PhotoPair | null>) {
    outstanding.current++
    setBusy(outstanding.current >= 3)
    const id = photoId(),
      at = Date.now()
    setFlash(true)
    setTimeout(() => setFlash(false), 120)
    chain.current = chain.current
      .then(async () => {
        const active = uploading.current
        if (active.size >= 2) await Promise.race(active)
        if (!mounted.current) return
        const canvas = source instanceof HTMLCanvasElement ? source : null
        const images = source instanceof HTMLCanvasElement ? undefined : await source
        if (!canvas && !images) {
          notify('촬영에 실패했어요. 카메라가 준비되면 다시 눌러 주세요.')
          return
        }
        if (!mounted.current) return
        const preview = images?.preview ?? (await thumb(canvas!))
        const beforeSendMs = Math.max(0, Date.now() - at)
        const upload = direct
          ? undefined
          : request(
              'photo/' + id + '/preview' + (beforeSendMs > 30000 ? '?delayed' : ''),
              token,
              'PUT',
              preview,
            )
        upload?.catch(() => {})
        const full = images?.full ?? (await compress(canvas!))
        if (album)
          exportPhoto(full).catch(() => notify('사진첩에 저장하지 못했어요. 사진 권한을 확인해 주세요.'))
        if (direct) {
          await Native.direct({ data: await base64(full) })
          await record({ id, at, preview, token, status: 'direct' })
        } else {
          const delivery = send({ id, at, preview, full, token, status: 'sending', beforeSendMs }, upload)
          if (pair.peer !== 'Android' || !upload) {
            await delivery
            return
          }
          // The relay assigns gallery order when a preview commits. Keep that
          // barrier while allowing the next frame to overlap a slow full upload.
          const tracked: Promise<void> = delivery
            .catch(() => notify('전송 내역을 저장할 공간이 부족해요.'))
            .finally(() => active.delete(tracked))
          active.add(tracked)
          await upload.catch(() => tracked)
        }
      })
      .catch(() =>
        notify(
          direct ? 'iPhone에 복사하지 못했어요.' : '사진 처리에 실패했어요. 저장 공간을 확인해 주세요.',
        ),
      )
      .finally(() => {
        outstanding.current--
        if (mounted.current) setBusy(outstanding.current >= 3)
      })
  }
  async function choose(file?: File) {
    if (!file) return
    try {
      const image = await createImageBitmap(file)
      take(frame(image))
      image.close()
    } catch {
      notify('이 사진을 열 수 없어요.')
    }
  }
  function tap(e: MouseEvent<HTMLElement>) {
    if (!ready) return
    if (phone.enabled) {
      const b = e.currentTarget.getBoundingClientRect()
      phone.focus(e.clientX - b.left, e.clientY - b.top).catch(() => notify('자동 초점을 사용하고 있어요.'))
      setFocus({ x: e.clientX, y: e.clientY })
      setTimeout(() => setFocus(undefined), 850)
      return
    }
    const v = video.current
    if (!v) return
    const r = v.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width,
      y = (e.clientY - r.top) / r.height
    if (x < 0 || y < 0 || x > 1 || y > 1) return
    const track = (v.srcObject as MediaStream).getVideoTracks()[0]
    const constraints = { advanced: [{ pointsOfInterest: [{ x, y }], focusMode: 'single-shot' }] }
    const caps = track.getCapabilities?.() ?? {}
    if (!(
      'pointsOfInterest' in caps ||
      (navigator.mediaDevices.getSupportedConstraints &&
        'pointsOfInterest' in navigator.mediaDevices.getSupportedConstraints())
    )) {
      notify('이 기기에서는 카메라가 자동으로 초점을 맞춰요.')
      return
    }
    track
      .applyConstraints(constraints as MediaTrackConstraints)
      .catch(() => notify('자동 초점을 사용하고 있어요.'))
    setFocus({ x: e.clientX, y: e.clientY })
    setTimeout(() => setFocus(undefined), 850)
  }
  const latest = jobs[0]
  return (
    <main className="camera">
      <div className="cam-top rail">
        <button className="icon" aria-label="촬영 옵션" onClick={() => setMenu('options')}>
          <SlidersHorizontal />
        </button>
        <Status live={direct || ((!!online || standby) && !offline)}>
          {direct
            ? 'Apple 공통 클립보드'
            : offline
              ? '오프라인'
              : online
                ? pair.peer + ' 연결됨'
                : standby
                  ? '절전 대기 · 촬영 가능'
                  : '수신 대기 · 임시 보관'}
        </Status>
        <button className="icon" aria-label="설정" onClick={settings}>
          <Settings />
        </button>
      </div>
      <div className="view" ref={phone.view} onClick={tap}>
        {!phone.enabled && (
          <div className="video-bounds" style={{ aspectRatio: aspect }}>
            <video
              ref={video}
              muted
              autoPlay
              playsInline
              onLoadedMetadata={(e) => {
                const v = e.currentTarget
                if (v.videoHeight) setAspect(v.videoWidth / v.videoHeight)
              }}
              onResize={(e) => {
                const el = e.currentTarget
                if (el.videoHeight) setAspect(el.videoWidth / el.videoHeight)
              }}
              style={{ transform: 'scale(' + zoom + ')' }}
            />
          </div>
        )}
        {phone.enabled && !ready && (
          <span role="status" className="warming">
            카메라 준비 중…
          </span>
        )}
        {fallback}
        {focus && <div className="focus" style={{ top: focus.y, left: focus.x }} />}
        {flash && <div className="flash" />}
        {ready && (
          <div className="zooms" onClick={(e) => e.stopPropagation()}>
            {[1, 1.5, 2, 3].map((z) => (
              <button key={z} onClick={() => setZoom(z)} aria-pressed={zoom === z}>
                {z}×
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="cam-bottom">
        <button className="feedback" onClick={() => setMenu('recent')} aria-live="polite">
          {latest && ['copied', 'direct'].includes(latest.status) && <Check size={17} />}
          {latest ? labels[latest.status] : '촬영하면 바로 전송돼요'}
        </button>
        <div className="rail shutter-row">
          <button className="recent-btn icon" aria-label="최근 전송 내역" onClick={() => setMenu('recent')}>
            {latest ? <img src={previewURL(latest.id, latest.preview)} alt="" /> : <History />}
          </button>
          <button className="shutter" aria-label="촬영" disabled={!ready || busy} onClick={trigger} />
          <button className="icon" aria-label="사진 선택" onClick={() => picker.current?.click()}>
            <ImagePlus />
          </button>
          <input
            hidden
            type="file"
            accept="image/*"
            ref={picker}
            onChange={(e) => {
              choose(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>
      </div>
      {menu === 'options' && (
        <Sheet title="촬영 옵션" close={() => setMenu(undefined)}>
          <div className="setting">
            <span>{native ? '기본 사진첩에도 저장' : '이 기기에도 다운로드'}</span>
            <Toggle
              label="사진 저장"
              on={album}
              change={() => {
                localStorage.album = album ? '0' : '1'
                setAlbum(!album)
              }}
            />
          </div>
          {canUseHandoff && (
            <>
              <div className="setting">
                <span>Apple 공통 클립보드 직결</span>
                <Toggle
                  label="직결 모드"
                  on={direct}
                  change={() => {
                    localStorage.direct = direct ? '0' : '1'
                    setDirect(!direct)
                  }}
                />
              </div>
              <p>
                같은 Apple 계정의 가까운 iPad에서 Handoff와 Wi-Fi, Bluetooth를 켜세요. 직결 촬영은 서버로
                전송되지 않아 수신 갤러리에 남지 않아요.
              </p>
            </>
          )}
        </Sheet>
      )}
      {menu === 'recent' && (
        <Sheet title="최근 전송 내역" close={() => setMenu(undefined)}>
          {!jobs.length && <p>아직 보낸 사진이 없어요.</p>}
          {jobs.some((j) => j.ackMs !== undefined) && (
            <details className="transfer-guide">
              <summary>수신 확인 시간은 어떻게 재나요?</summary>
              <p>
                수신 확인은 촬영부터 이 기기가 결과를 받을 때까지예요. 태블릿에는 더 일찍 붙여넣을 수
                있어요.
              </p>
              <p>
                전송 전은 업로드가 시작되기까지의 시간이에요. 태블릿 응답은 서버가 미리보기를 받기 시작한 뒤
                태블릿의 복사 또는 저장 결과를 받기까지예요.
              </p>
            </details>
          )}
          {jobs.map((j) => (
            <div className="job" key={j.id}>
              <img src={previewURL(j.id, j.preview)} alt="" />
              <div>
                {labels[j.status]}
                <small>
                  {j.error || new Date(j.at).toLocaleTimeString('ko')}
                  {j.ackMs !== undefined && ' · 수신 확인 ' + seconds(j.ackMs)}
                </small>
                {j.ackMs !== undefined && j.relayMs !== undefined && (
                  <small className="transfer-times">
                    {j.beforeSendMs !== undefined && <span>전송 전 {seconds(j.beforeSendMs)}</span>}
                    <span>태블릿 응답 {seconds(j.relayMs)}</span>
                  </small>
                )}
              </div>
              {j.status === 'failed' && (
                <button className="link" onClick={() => retry(j)}>
                  <RefreshCw size={14} />
                  재전송
                </button>
              )}
            </div>
          ))}
        </Sheet>
      )}
    </main>
  )
}
