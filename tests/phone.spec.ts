import { expect, test, type Page } from '@playwright/test'

const relay = 'https://relay.example.test'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
type Probe = { seen: { method: string; args: Record<string, number> }[] }
const calls = (page: Page, key: string) =>
  page.evaluate(
    (k) => (window as unknown as Probe).seen.filter((c) => c.method === k).map((c) => c.args),
    key,
  )

async function boot(page: Page, mode = 'native') {
  const preview: number[] = []
  const full: number[] = []
  await page.addInitScript(
    ({ mode, relay }) => {
      localStorage.relay = relay
      if (mode !== 'new') {
        localStorage.role = 'send'
        localStorage.send = JSON.stringify({
          peer: mode === 'apple' ? 'iPad' : 'Android',
          token: 'ios-test',
        })
      }
      if (mode === 'staleApple') localStorage.direct = '1'
      const seen: Probe['seen'] = []
      const methods = (names: string[]) => names.map((name) => ({ name, rtype: 'promise' }))
      let n = 0
      Object.assign(window, {
        seen,
        webkit: { messageHandlers: { bridge: {} } },
        Capacitor: {
          PluginHeaders: [
            { name: 'SnapCamera', methods: methods(['start', 'layout', 'stop', 'zoom', 'focus', 'shoot']) },
            { name: 'Snap', methods: methods(['exportPhoto', 'direct', 'haptic']) },
          ],
          nativePromise: async (_: string, method: string, args: Record<string, number>) => {
            seen.push({ method, args })
            if (method === 'start' && mode === 'unavailable') throw Error('No camera')
            if (method === 'haptic' && mode === 'noHaptics') throw Error('no hardware')
            if (method !== 'shoot') return
            const index = ++n
            if (index === 1 && mode === 'busy') throw Error('busy')
            if (index === 1) await new Promise((r) => setTimeout(r, 300))
            const jpeg = btoa(String.fromCharCode(255, 216, index, 255, 217))
            return { preview: jpeg, full: jpeg }
          },
        },
      })
    },
    { mode, relay },
  )
  // Never submit a frame to the production relay from a UI test.
  await page.route('**/*', async (route) => {
    const req = route.request()
    if (req.url().startsWith('http://127.0.0.1:3293/')) return route.continue()
    if (!req.url().startsWith(relay + '/api/')) return route.abort()
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Delayed',
      'Access-Control-Allow-Methods': 'GET,PUT,POST,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    const url = new URL(req.url())
    if (url.pathname === '/api/join') {
      expect(req.postDataJSON()).toEqual({ device: 'iPhone', code: '234567' })
      await route.fulfill({ headers, json: { peer: 'Android', token: 'ios-test' } })
    } else if (url.pathname === '/api/state') {
      await new Promise((r) => setTimeout(r, 140))
      await route.fulfill({
        headers,
        json: { paired: true, online: false, standby: true, version: 'a', receipts: [] },
      })
    } else if (req.method() === 'PUT') {
      const data = req.postDataBuffer()!
      expect(req.headers().authorization).toBe('Bearer ios-test')
      expect(req.headers()['content-type']).toBe('image/jpeg')
      const target = url.pathname.endsWith('/preview') ? preview : full
      target.push(data[2])
      await route.fulfill({ headers, json: { receipt: target === full ? 'copied' : null } })
    } else await route.abort()
  })
  await page.goto('/')
  if (mode === 'new') {
    await page.getByRole('button', { name: /촬영하기/ }).click()
    await page.getByLabel('또는 6자리 코드 입력').fill('234567')
    await button(page, '연결하기').click()
  }
  await expect(button(page, '촬영')).toBeEnabled()
  await expect(page.getByText('절전 대기 · 촬영 가능')).toBeVisible()
  return { preview, full }
}

test('late first native frame cannot invert transmission order or save to Photos', async ({ page }) => {
  const { preview, full } = await boot(page)
  await expect.poll(() => calls(page, 'start')).toHaveLength(1)
  for (let i = 0; i < 3; i++) await button(page, '촬영').click()
  await expect.poll(() => preview).toEqual([1, 2, 3])
  await expect.poll(() => full.length).toBe(3)
  expect([...full].sort()).toEqual([1, 2, 3])
  await expect(page.getByText('태블릿 클립보드 복사됨')).toBeVisible()
  expect(await calls(page, 'exportPhoto')).toHaveLength(0)
  expect(await calls(page, 'direct')).toHaveLength(0)
  await button(page, '최근 전송 내역').click()
  await expect(page.locator('.job')).toHaveCount(3)
})

test('zoom, focus and landscape controls; background stops camera and foreground resumes', async ({
  page,
}) => {
  await boot(page)
  await button(page, '2×').click()
  await expect.poll(async () => (await calls(page, 'zoom')).at(-1)?.factor).toBe(2)
  const view = page.locator('.view')
  await view.click({ position: { x: 80, y: 70 } })
  await expect.poll(() => calls(page, 'focus')).toEqual([{ x: 80, y: 70 }])
  await page.setViewportSize({ width: 844, height: 390 })
  await expect.poll(async () => (await calls(page, 'layout')).at(-1)?.width).toBeGreaterThan(515)
  for (const item of ['촬영', '사진 선택', '최근 전송 내역', '촬영 옵션', '설정', '1×', '3×']) {
    const b = button(page, item)
    await expect(b).toBeInViewport({ ratio: 0.96 })
    await b.click({ trial: true, timeout: 2000 })
  }
  for (const hidden of [true, false]) {
    await page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    if (hidden) await expect(button(page, '촬영')).toBeDisabled()
    else await expect(button(page, '촬영')).toBeEnabled()
  }
  expect(await calls(page, 'stop')).toHaveLength(1)
  expect(await calls(page, 'start')).toHaveLength(2)
  await expect.poll(async () => (await calls(page, 'zoom')).at(-1)?.factor).toBe(2)
})

test('a rejected shutter does not block the next upload', async ({ page }) => {
  const { preview } = await boot(page, 'busy')
  await button(page, '촬영').click()
  await expect(page.getByText(/촬영에 실패했어요/)).toBeVisible()
  expect(await calls(page, 'haptic')).toHaveLength(0)
  await button(page, '촬영').click()
  await expect.poll(() => preview).toEqual([2])
  expect(await calls(page, 'haptic')).toHaveLength(1)
})

test('when the native camera cannot start, WebKit capture is used', async ({ page }) => {
  const { full } = await boot(page, 'unavailable')
  await expect(page.locator('.view video')).toBeVisible()
  await button(page, '촬영').click()
  await expect.poll(() => full).toHaveLength(1)
  expect(await calls(page, 'shoot')).toHaveLength(0)
})

test('iPhone connects by code using a configured relay and reopens in capture', async ({ page }) => {
  await boot(page, 'new')
  await expect.poll(() => calls(page, 'start')).toHaveLength(1)
  await page.reload()
  await expect(button(page, '촬영')).toBeEnabled()
  expect(await page.evaluate(() => localStorage.relay)).toBe(relay)
  await expect(page.getByText('절전 대기 · 촬영 가능')).toBeVisible()
})
test('Android pair ignores a stale Apple-only preference and Photos remains opt-in', async ({ page }) => {
  const { full } = await boot(page, 'staleApple')
  await button(page, '촬영 옵션').click()
  await expect(page.getByText('Apple 공통 클립보드 직결')).toHaveCount(0)
  const album = page.getByRole('switch', { name: '사진 저장' })
  await expect(album).not.toBeChecked()
  await album.click()
  await button(page, '닫기').click()
  await button(page, '촬영').click()
  await expect.poll(() => calls(page, 'exportPhoto')).toHaveLength(1)
  await expect.poll(() => full).toEqual([1])
  expect(await calls(page, 'direct')).toHaveLength(0)
})
test('Apple direct mode bypasses relay uploads', async ({ page }) => {
  const { preview, full } = await boot(page, 'apple')
  await button(page, '촬영 옵션').click()
  await page.getByRole('switch', { name: '직결 모드' }).click()
  await button(page, '닫기').click()
  await button(page, '촬영').click()
  await expect(page.getByText('iPhone 클립보드에 복사됨')).toBeVisible()
  expect(await calls(page, 'direct')).toHaveLength(1)
  expect([...preview, ...full]).toEqual([])
})

test('manual code fallback on a new iPhone requires a trusted HTTPS host', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { webkit: { messageHandlers: { bridge: {} } } })
  })
  const external: string[] = []
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith('http://127.0.0.1:3293/')) return route.continue()
    external.push(url)
    return route.abort()
  })
  await page.goto('/')
  await page.getByRole('button', { name: /촬영하기/ }).click()
  await button(page, '6자리 코드로 연결').click()
  await expect(page.getByText('릴레이 서버 연결')).toBeVisible()
  const input = page.locator('input[type=url]')
  for (const invalid of [
    'http://relay.example.test',
    'https://relay.example.test/path',
    'https://relay.example.test/?value=1',
  ]) {
    await input.fill(invalid)
    await button(page, '저장하기').click()
    await expect(page.getByRole('alert')).toBeVisible()
  }
  await input.fill(relay)
  await button(page, '저장하기').click()
  await expect(page.getByText('릴레이 서버 연결')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.relay)).toBe(relay)
  await expect(page.getByLabel('또는 6자리 코드 입력')).toBeVisible()
  expect(external).toEqual([])
})

test('viewfinder grid persists without intercepting focus; new shots show progress', async ({ page }) => {
  await boot(page)
  await expect(page.locator('.camera-grid')).toHaveCount(0)
  await button(page, '촬영 옵션').click()
  await page.getByRole('switch', { name: '촬영 격자선' }).click()
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(page.locator('.camera-grid')).toBeVisible()
  await page.locator('.view').click({ position: { x: 50, y: 90 } })
  await expect.poll(() => calls(page, 'focus')).toEqual([{ x: 50, y: 90 }])
  await button(page, '촬영').click()
  await expect(page.locator('.feedback')).toHaveText('사진 처리 중…')
  await expect(page.locator('.feedback')).toHaveText('태블릿 클립보드 복사됨')
})

test('햅틱 피드백은 촬영 성공 시 한 번만 요청하며 꺼 둔 설정은 유지된다', async ({ page }) => {
  const { full } = await boot(page)
  await button(page, '촬영').click()
  await expect.poll(() => full.length).toBe(1)
  expect(await calls(page, 'haptic')).toHaveLength(1)
  await button(page, '설정').click()
  await page.getByRole('switch', { name: '햅틱 피드백' }).click()
  await page.reload()
  await button(page, '설정').click()
  await expect(page.getByRole('switch', { name: '햅틱 피드백' })).not.toBeChecked()
  await button(page, '닫기').click()
  await button(page, '촬영').click()
  await expect.poll(() => full.length).toBe(2)
  expect(await calls(page, 'haptic')).toHaveLength(0)
})

test('햅틱 미지원과 동작 줄이기 설정에서도 연속 촬영 상태를 구분한다', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { full } = await boot(page, 'noHaptics')
  await page.locator('.shutter').evaluate((b: HTMLButtonElement) => {
    b.click()
    b.click()
  })
  await expect(page.locator('.queued-count')).toHaveText('2')
  await expect(page.locator('.flash')).not.toBeVisible()
  await expect.poll(() => full.length).toBe(2)
  await expect(page.locator('.feedback')).toHaveText('태블릿 클립보드 복사됨')
  await expect(page.locator('.queued-count')).toHaveCount(0)
  await expect(page.locator('.recent-btn')).toHaveAttribute('data-stacked', 'true')
})
