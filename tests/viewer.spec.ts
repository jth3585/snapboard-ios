import { test, expect, type Page } from '@playwright/test'

async function openViewer(page: Page) {
  await page.addInitScript(() => {
    localStorage.role = 'receive'
    localStorage.receive = JSON.stringify({ peer: 'iPhone', token: 'mock' })
    localStorage.relay = 'https://relay.test'
    let changed = () => {}
    const make = (seq: number) => ({
      id: String(seq),
      seq,
      at: Date.now(),
      src:
        'data:image/svg+xml,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><text y="100">' +
            seq +
            '</text></svg>',
        ),
    })
    const items = Array.from({ length: 18 }, (_, i) => make(18 - i))
    const methods = ['configure', 'addListener', 'removeListener', 'gallery', 'copy', 'erase'].map(
      (name) => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' }),
    )
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: [{ name: 'Snap', methods }],
        nativeCallback: (_: string, m: string, _args: unknown, cb: () => void) => {
          if (m === 'addListener') changed = cb
          return 'mock'
        },
        nativePromise: async (_: string, m: string, opts: { id: string }) => {
          if (m === 'gallery')
            return {
              items: [...items],
              running: true,
              online: true,
              pushState: 'connecting',
              windowSeconds: 600,
            }
          if (m === 'copy') sessionStorage.copied = opts.id
          if (m === 'erase') sessionStorage.deleted = opts.id
        },
      },
    })
    window.addEventListener('incoming', () => {
      items.unshift(make(19))
      changed()
    })
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.locator('.caption time').first().click()
  await page.locator('.viewer-image img').evaluate((el) => (el as HTMLImageElement).decode())
  return {
    btn: (name: string) => page.getByRole('dialog').getByRole('button', { name, exact: true }),
    area: page.locator('.viewer-image'),
    nav: page.locator('.viewer-nav'),
  }
}

test('분할 화면에서 확대 중 새 사진이 도착해도 복사할 사진과 확대 배율을 유지한다', async ({ page }) => {
  await page.setViewportSize({ width: 355, height: 750 })
  const { btn, area, nav } = await openViewer(page)
  await expect(page.locator('.filmstrip button')).toHaveCount(11)
  await expect(area).toHaveCSS('width', '355px')
  await area.dblclick()
  await expect(btn('화면에 맞추기')).toHaveText('2.5×')
  await page.evaluate(() => window.dispatchEvent(new Event('incoming')))
  await expect(nav).toContainText('2 / 19')
  await expect(btn('화면에 맞추기')).toHaveText('2.5×')
  await expect(btn('2번째 사진')).toHaveAttribute('aria-current', 'true')
  await btn('전체 복사').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.copied)).toBe('18')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.marked .photo')).toHaveAttribute('data-photo', '18')
})

test('핀치와 한 손가락 이동은 사진을 넘기지 않고, 두 번 탭과 좌우 넘기기를 구분한다', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 })
  const { btn, area, nav } = await openViewer(page)
  const touch = (steps: [string, number[], number[]?][]) =>
    area.evaluate((el, steps) => {
      const make = (x: number, i: number) =>
        new Touch({ identifier: i, target: el, clientX: x, clientY: 310 })
      for (const [type, points, changed] of steps)
        el.dispatchEvent(
          new TouchEvent('touch' + type, {
            bubbles: true,
            touches: points.map(make),
            changedTouches: (changed || points).map(make),
          }),
        )
    }, steps)
  await touch([
    ['start', [400, 560]],
    ['move', [320, 640]],
    ['end', [320], [640]],
    ['move', [230]],
    ['end', [], [200]],
  ])
  await expect(btn('화면에 맞추기')).toHaveText('2×')
  await expect(nav).toContainText('1 / 18')
  const before = await area.locator('img').evaluate((el) => el.getBoundingClientRect().left)
  await touch([
    ['start', [450]],
    ['move', [310]],
    ['end', [], [300]],
  ])
  await expect(nav).toContainText('1 / 18')
  await expect
    .poll(() => area.locator('img').evaluate((el) => el.getBoundingClientRect().left))
    .toBeLessThan(before)
  await touch([
    ['start', [460]],
    ['end', [], [460]],
    ['start', [460]],
    ['end', [], [460]],
  ])
  await expect(btn('화면에 맞추기')).toHaveText('1×')
  await touch([
    ['start', [410]],
    ['end', [], [210]],
  ])
  await expect(nav).toContainText('2 / 18')
  await touch([
    ['start', [350]],
    ['end', [], [350]],
    ['start', [350]],
    ['end', [], [350]],
  ])
  await expect(btn('화면에 맞추기')).toHaveText('2.5×')
  await expect
    .poll(() =>
      area.locator('img').evaluate((el) => {
        const matrix = new DOMMatrix(getComputedStyle(el).transform)
        return Math.round(matrix.m41)
      }),
    )
    .toBe(195)
})

test('배율 상한, 창 회전, 사진 전환과 삭제 확인 상태를 분리한다', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const { btn, nav } = await openViewer(page)
  await btn('확대').click()
  for (let i = 0; i < 6; i++) await page.keyboard.press('=')
  await expect(btn('화면에 맞추기')).toHaveText('6×')
  await expect(btn('확대')).toBeDisabled()
  await page.setViewportSize({ width: 320, height: 680 })
  await expect(btn('화면에 맞추기')).toHaveText('1×')
  await btn('확대').click()
  await btn('3번째 사진').click()
  await expect(nav).toContainText('3 / 18')
  await expect(btn('화면에 맞추기')).toHaveText('1×')
  await btn('삭제').click()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await expect(nav).toContainText('3 / 18')
  expect(await page.evaluate(() => sessionStorage.deleted)).toBeUndefined()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
