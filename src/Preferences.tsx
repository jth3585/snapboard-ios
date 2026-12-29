import { useState } from 'react'
import {
  ArrowLeftRight,
  BookOpen,
  ChevronRight,
  Clock3,
  MonitorSmartphone,
  Moon,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
  Tablet,
  Trash2,
  Unlink,
  Wifi,
  SunMoon,
  Vibrate,
} from 'lucide-react'
import { android, ios, native, type Pair, type Role } from './platform'
import { Sheet, Toggle } from './ui'

const choices = [
  ['system', '기기 설정', SunMoon],
  ['light', '라이트', Sun],
  ['dark', '다크', Moon],
] as const
type Theme = (typeof choices)[number][0]
const appearance = matchMedia('(prefers-color-scheme: dark)')
const selected = (): Theme => choices.find(([key]) => key === localStorage.appearance)?.[0] ?? 'system'

function applyTheme() {
  const choice = selected()
  const dark = choice === 'system' ? appearance.matches : choice === 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#151614' : '#fafaf7')
}
// Keep the theme active when settings is closed and on return from the background.
applyTheme()
appearance.addEventListener('change', applyTheme)
window.addEventListener('pageshow', applyTheme)
document.addEventListener('visibilitychange', applyTheme)

function Appearance() {
  const [current, setCurrent] = useState(selected)
  return (
    <section>
      <h3>화면 모드</h3>
      <div role="group" aria-label="화면 모드" className="appearance">
        {choices.map(([key, label, Icon]) => (
          <button
            key={key}
            aria-pressed={current === key}
            onClick={() => {
              localStorage.appearance = key
              applyTheme()
              setCurrent(key)
            }}
          >
            <Icon size={18} />
            {label}
          </button>
        ))}
      </div>
    </section>
  )
}

type Props = {
  role: Role | null
  pair?: Pair
  days: number
  setDays: (days: number) => void
  open: (page: 'guide' | 'android' | 'ipad' | 'host' | 'replace' | 'unpair' | 'empty' | 'swap') => void
  close: () => void
  version: string
}
export function Preferences({ role, pair, days, setDays, open, close, version }: Props) {
  const [haptics, setHaptics] = useState(localStorage.haptics !== '0')
  const Device = role === 'send' ? Smartphone : Tablet
  return (
    <Sheet title="설정" close={close} className={role ? 'preferences paired-settings' : 'preferences'}>
      <div className="preferences-body">
        {role && (
          <div>
            <section>
              <h3>기기 관리</h3>
              <div className="preference-group">
                <div className="device-summary">
                  <span className={'device-mark ' + role}>
                    <Device size={23} />
                  </span>
                  <div>
                    <strong>{role === 'send' ? '스마트폰 · 촬영하기' : '태블릿 · 받기'}</strong>
                    <p>{pair ? '연결한 기기  ·  ' + pair.peer : '연결한 기기 없음'}</p>
                  </div>
                </div>
                <button className="setting" onClick={() => open('swap')}>
                  <ArrowLeftRight />
                  역할 변경
                  <ChevronRight />
                </button>
                {pair && (
                  <>
                    <button className="setting" onClick={() => open('replace')}>
                      <RefreshCw />
                      다른 기기 연결
                      <ChevronRight />
                    </button>
                    <button className="setting danger" onClick={() => open('unpair')}>
                      <Unlink />
                      연결 해제
                      <ChevronRight />
                    </button>
                  </>
                )}
              </div>
            </section>
            {role === 'receive' && (
              <section>
                <h3>갤러리 관리</h3>
                <div className="preference-group">
                  <label className="setting">
                    <Clock3 />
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
                </div>
              </section>
            )}
          </div>
        )}
        <div>
          <Appearance />
          {native && (
            <div className="preference-group touch-option">
              <div className="setting">
                <Vibrate />
                <div>
                  햅틱 피드백<p>촬영하거나 직접 복사할 때</p>
                </div>
                <Toggle
                  label="햅틱 피드백"
                  on={haptics}
                  change={() => {
                    localStorage.haptics = haptics ? '0' : '1'
                    setHaptics(!haptics)
                  }}
                />
              </div>
            </div>
          )}
          <section>
            <h3>도움말</h3>
            <div className="preference-group">
              <button className="setting" onClick={() => open('guide')}>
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
            </div>
          </section>
        </div>
      </div>
      <small className="version">{version}</small>
    </Sheet>
  )
}
