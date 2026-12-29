import { expect, test, type Page } from '@playwright/test'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
type Call = {
  method: string
  args: { corners?: number[]; crop?: boolean; aspect?: number; revision?: number; pause?: boolean }
}
type Fixture = { calls: Call[]; scene: string; fail: boolean }
const calls = (page: Page, method: string) =>
  page.evaluate(
    (method) => (window as unknown as Fixture).calls.filter((c) => c.method === method).map((c) => c.args),
    method,
  )
const fire = (page: Page, scene: string) =>
  page.evaluate((value) => {
    ;(window as unknown as Fixture).scene = value
  }, scene)
async function boot(page: Page) {
  const uploads: number[] = []
  await page.addInitScript(() => {
    localStorage.relay = 'https://relay.example.test'
    localStorage.role = 'send'
    localStorage.send = JSON.stringify({ token: 'test', peer: 'Android' })
    const view = window as unknown as Fixture
    view.calls = []
    view.scene = 'board'
    let landscape = false,
      revision = 1
    const update = () => {
      if (landscape !== innerWidth > innerHeight) {
        revision++
        landscape = !landscape
      }
      return { revision, smartCrop: true }
    }
    function frame() {
      const c = document.createElement('canvas')
      const w = (c.width = landscape ? 416 : 312),
        h = (c.height = landscape ? 312 : 416)
      const ctx = c.getContext('2d')!
      ctx.fillStyle = '#ac9778'
      ctx.fillRect(0, 0, w, h)
      if (view.scene !== 'blank') {
        ctx.fillStyle = '#192d28'
        ctx.beginPath()
        for (const [x, y] of [
          [0.1, 0.26],
          [0.9, 0.33],
          [0.92, 0.65],
          [0.12, 0.7],
        ])
          ctx.lineTo(x * w, y * h)
        ctx.closePath()
        ctx.fill()
      }
      return { jpeg: c.toDataURL('image/jpeg', 0.9).split(',')[1], aspect: w / h }
    }
    const methods = (names: string[]) => names.map((name) => ({ name, rtype: 'promise' }))
    Object.assign(window, {
      webkit: { messageHandlers: { bridge: {} } },
      Capacitor: {
        PluginHeaders: [
          {
            name: 'SnapCamera',
            methods: methods(['start', 'layout', 'stop', 'sample', 'zoom', 'focus', 'shoot']),
          },
          { name: 'Snap', methods: methods(['haptic', 'direct', 'exportPhoto']) },
        ],
        nativePromise: async (_plugin: string, method: string, args: Call['args'] = {}) => {
          view.calls.push({ method, args })
          if (method === 'start' || method === 'layout') return update()
          if (method === 'sample' && !args.pause) {
            const value = frame()
            if (view.scene === 'slow') await new Promise((r) => setTimeout(r, 620))
            return value
          }
          if (method === 'shoot') {
            const cropped = !!args.crop && !view.fail
            const blob = btoa(String.fromCharCode(255, 216, cropped ? 33 : 77, 255, 217))
            return { preview: blob, full: blob, cropped }
          }
        },
      },
    })
  })
  await page.route('**/*', async (route) => {
    const req = route.request()
    if (req.url().startsWith('http://127.0.0.1:3293/')) return route.continue()
    if (!req.url().startsWith('https://relay.example.test/api/')) return route.abort()
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Delayed',
      'Access-Control-Allow-Methods': 'GET,PUT,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    if (req.method() === 'PUT') {
      uploads.push(req.postDataBuffer()![2])
      return route.fulfill({ headers, json: { receipt: 'copied' } })
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
    await route.fulfill({ headers, json: { paired: true, online: true, version: 'a', receipts: [] } })
  })
  await page.goto('/')
  await expect(page.locator('.board-grip')).toHaveCount(4)
  return uploads
}
test('camera frames reach the detector, crop is confirmed for both sizes and lock survives a burst', async ({
  page,
}) => {
  const uploads = await boot(page)
  const rect = await page.locator('.board-guide').boundingBox()
  expect(rect!.width / rect!.height).toBeCloseTo(0.75, 2)
  await button(page, '촬영').tap()
  await expect.poll(() => uploads).toEqual([33, 33])
  const first = (await calls(page, 'shoot'))[0]
  expect(first.crop).toBe(true)
  expect(first.corners).toHaveLength(8)
  for (const [i, value] of [0.1, 0.26, 0.9, 0.33, 0.92, 0.65, 0.12, 0.7].entries())
    expect(first.corners![i]).toBeCloseTo(value, 2)
  await button(page, '왼쪽 위 모서리').press('ArrowRight')
  await button(page, '영역 고정').tap()
  await expect(button(page, '고정 해제')).toBeVisible()
  const paused = (await calls(page, 'sample')).length
  await fire(page, 'blank')
  for (let i = 0; i < 3; i++) await button(page, '촬영').click()
  await expect.poll(() => uploads.length).toBe(8)
  const shots = await calls(page, 'shoot')
  expect(shots[1].corners![0]).toBeCloseTo(first.corners![0] + 0.004, 4)
  expect(shots[1]).toEqual(shots[3])
  expect((await calls(page, 'sample')).length).toBe(paused)
  expect(await calls(page, 'exportPhoto')).toHaveLength(0)
  await button(page, '고정 해제').click()
  await expect(button(page, '직접 지정')).toBeVisible()
  await expect(button(page, '촬영')).toBeDisabled()
  await button(page, '직접 지정').tap()
  await expect(button(page, '촬영')).toBeEnabled()
  await button(page, '일반 촬영').tap()
  await button(page, '촬영').tap()
  await expect.poll(() => uploads.slice(-2)).toEqual([77, 77])
  expect((await calls(page, 'shoot')).at(-1)?.crop).toBeUndefined()
})
test('rotation, changing zoom and resuming invalidate the lock; stale samples cannot rearm it', async ({
  page,
}) => {
  await boot(page)
  await button(page, '영역 고정').tap()
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(button(page, '영역 고정')).toBeVisible()
  const box = await page.locator('.board-guide').boundingBox()
  expect(box!.width / box!.height).toBeCloseTo(4 / 3, 2)
  for (const label of [
    '자동 크롭',
    '일반 촬영',
    '촬영',
    '영역 고정',
    '1×',
    '2×',
    '3×',
    '사진 선택',
    '촬영 옵션',
    '설정',
  ]) {
    const item = button(page, label)
    await expect(item).toBeInViewport({ ratio: 0.98 })
    await item.click({ trial: true, timeout: 2500 })
  }
  await button(page, '촬영').tap()
  expect((await calls(page, 'shoot'))[0].revision).toBe(2)
  await button(page, '영역 고정').click()
  await fire(page, 'blank')
  await button(page, '2×').tap()
  await expect(button(page, '직접 지정')).toBeVisible()
  await expect(button(page, '촬영')).toBeDisabled()
  await fire(page, 'board')
  await button(page, '영역 고정').click()
  for (const hidden of [true, false]) {
    await page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    if (hidden) await expect(button(page, '촬영')).toBeDisabled()
  }
  await expect(button(page, '영역 고정')).toBeVisible()
  await fire(page, 'slow')
  await page.waitForTimeout(400)
  await button(page, '일반 촬영').tap()
  await page.waitForTimeout(710)
  await expect(page.locator('.board-grip')).toHaveCount(0)
  await expect(button(page, '일반 촬영')).toHaveAttribute('aria-pressed', 'true')
})
test('an unconfirmed native correction never uploads the original', async ({ page }) => {
  const uploads = await boot(page)
  await page.evaluate(() => {
    ;(window as unknown as Fixture).fail = true
  })
  await button(page, '촬영').tap()
  await expect(page.getByText(/촬영에 실패했어요/)).toBeVisible()
  expect(uploads).toEqual([])
  expect(await calls(page, 'haptic')).toHaveLength(0)
})
