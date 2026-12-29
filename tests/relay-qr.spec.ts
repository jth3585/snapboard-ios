import { expect, test, type Page } from '@playwright/test'
import QRCode from 'qrcode'

const relay = 'https://lab-tablet.example.test'
const qr = 'X'.repeat(43)
const link = relay + '/#pair=' + qr
const token = 'Z'.repeat(43)
const action = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const saved = (page: Page) => page.evaluate(() => [localStorage.relay || '', localStorage.send || ''])

// Feed an actual QR bitmap through the scan loop and jsQR decoder, without a real camera.
async function frame(page: Page, data: string) {
  const image = await QRCode.toDataURL(data, { width: 420, margin: 4 })
  await page.evaluate(async (src) => {
    const picture = new Image()
    picture.src = src
    await picture.decode()
    const canvas = document.querySelector<HTMLCanvasElement>('#camera-source')!
    canvas.getContext('2d')!.drawImage(picture, 30, 30)
  }, image)
}

async function start(
  page: Page,
  options: { configured?: boolean; expired?: boolean; malformed?: boolean } = {},
) {
  const contacted: string[] = []
  await page.addInitScript(
    ({ configured, relay }) => {
      if (configured) localStorage.relay = relay
      Object.assign(window, {
        webkit: { messageHandlers: { bridge: {} } },
        Capacitor: {
          PluginHeaders: [
            {
              name: 'SnapCamera',
              methods: ['start', 'layout', 'stop'].map((name) => ({ name, rtype: 'promise' })),
            },
          ],
          nativePromise: async () => undefined,
        },
      })
      navigator.mediaDevices.getUserMedia = async () => {
        let canvas = document.querySelector<HTMLCanvasElement>('#camera-source')
        if (!canvas) {
          canvas = document.createElement('canvas')
          canvas.id = 'camera-source'
          canvas.width = canvas.height = 480
          canvas.hidden = true
          document.body.appendChild(canvas)
          const ctx = canvas.getContext('2d')!
          ctx.fillStyle = '#232637'
          ctx.fillRect(0, 0, 480, 480)
          setInterval(() => ctx.fillRect(0, 0, 1, 1), 100)
        }
        return canvas.captureStream(15)
      }
    },
    { configured: options.configured, relay },
  )
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === 'http://127.0.0.1:3293') return route.continue()
    const path = url.pathname
    contacted.push(url.origin + path)
    if (url.origin !== relay) return route.abort()
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    if (path === '/api/join') {
      expect(req.method()).toBe('POST')
      expect(req.headers().authorization).toBeUndefined()
      expect(req.postDataJSON()).toEqual({ device: 'iPhone', qr })
      if (options.expired) return route.fulfill({ headers, status: 404, json: { error: 'INVALID_CODE' } })
      if (options.malformed) return route.fulfill({ headers, json: { peer: 'Android' } })
      return route.fulfill({ headers, json: { peer: 'Android', token } })
    }
    if (path === '/api/state') {
      expect(req.headers().authorization).toBe('Bearer ' + token)
      await new Promise((resolve) => setTimeout(resolve, 160))
      return route.fulfill({ headers, json: { paired: true, online: true, version: 'a', receipts: [] } })
    }
    return route.abort()
  })
  await page.goto('/')
  await page.getByRole('button', { name: /촬영하기/ }).click()
  await expect(page.locator('#camera-source')).toBeAttached()
  return contacted
}

test('new iPhone reads a tablet QR locally, confirms the origin and restores capture after reload', async ({
  page,
}) => {
  const requests = await start(page)
  if (process.env.SNAPBOARD_PREVIEWS) {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: process.env.SNAPBOARD_PREVIEWS + '/scan.png' })
  }
  await frame(page, link)
  await expect(page.getByText(relay, { exact: true })).toBeVisible()
  if (process.env.SNAPBOARD_PREVIEWS) {
    await page.screenshot({ path: process.env.SNAPBOARD_PREVIEWS + '/confirm.png' })
  }
  await page.setViewportSize({ width: 320, height: 640 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect(await page.locator('body').innerText()).not.toContain(qr)
  expect(requests).toEqual([])
  expect(await saved(page)).toEqual(['', ''])
  await action(page, '연결하고 촬영하기').click()
  await expect(action(page, '촬영')).toBeEnabled()
  expect(await saved(page)).toEqual([relay, JSON.stringify({ token, peer: 'Android' })])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(qr)
  await page.reload()
  await expect(action(page, '촬영')).toBeEnabled()
  expect(requests.filter((url) => url.endsWith('/join'))).toHaveLength(1)
})

test('no automatic connections to malformed, untrusted or dismissed invitations', async ({ page }) => {
  const requests = await start(page)
  for (const bad of [
    'http://elsewhere.example/',
    'https://name@elsewhere.example/',
    relay + '/wrong/',
    relay + '/?a=1',
  ]) {
    await frame(page, bad + '#pair=' + qr)
    await expect(page.getByRole('alert')).toContainText('발급한 QR')
    await page.waitForTimeout(380)
    await expect(action(page, '연결하고 촬영하기')).toHaveCount(0)
  }
  await frame(page, link)
  await expect(action(page, '다시 스캔')).toBeVisible()
  await action(page, '다시 스캔').click()
  await expect(page.getByRole('heading', { name: '태블릿 연결하기' })).toBeVisible()
  await page.waitForTimeout(650)
  await expect(action(page, '연결하고 촬영하기')).toHaveCount(0)
  expect(requests).toEqual([])
  expect(await saved(page)).toEqual(['', ''])
})

test('configured devices never adopt a different server from a QR', async ({ page }) => {
  const requests = await start(page, { configured: true })
  await frame(page, 'https://other.example/#pair=' + qr)
  await expect(page.getByRole('alert')).toBeVisible()
  expect(requests).toEqual([])
  expect(await saved(page)).toEqual([relay, ''])
  await frame(page, link)
  await expect(action(page, '촬영')).toBeEnabled()
})

for (const failure of ['expired', 'malformed'])
  test('no relay saved for ' + failure + ' reply', async ({ page }) => {
    await start(page, { [failure]: true })
    await frame(page, link)
    await action(page, '연결하고 촬영하기').click()
    await expect(page.getByRole('alert')).toContainText(failure === 'expired' ? '만료' : '연결할 수 없어요')
    expect(await saved(page)).toEqual(['', ''])
  })
