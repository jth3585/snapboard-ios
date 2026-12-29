import { test, expect } from '@playwright/test'

test('화면 모드가 기기를 따라가고 직접 선택한 모드만 재시작 후에도 유지된다', async ({ page }) => {
  const root = page.locator('html')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(root).toHaveAttribute('data-theme', 'light')
  await button('설정').click()
  await expect(button('기기 설정')).toHaveAttribute('aria-pressed', 'true')
  await button('다크').click()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('dialog')).toHaveCSS('color-scheme', 'dark')
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await button('설정').click()
  await expect(button('다크')).toHaveAttribute('aria-pressed', 'true')
  await button('라이트').click()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-theme', 'light')
  await button('기기 설정').click()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('dialog').getByRole('button', { name: '사용 가이드' }).click()
  await expect(page.getByRole('heading', { name: '두 기기 연결하기' })).toBeVisible()
  await button('닫기').click()
  await expect(page.getByRole('dialog', { name: '설정' })).toBeVisible()
  await button('닫기').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
test('역할 선택과 연결 화면에서 작은 화면과 가로 회전 지원', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  const devices = [
    [320, 630],
    [390, 844],
    [844, 390],
    [768, 1024],
    [1100, 740],
  ]
  for (const [width, height] of devices) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.role.receive')).toBeInViewport({ ratio: 0.99 })
    await expect(page.locator('.role.send')).toBeInViewport({ ratio: 0.99 })
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width)
  }
  await page.locator('.role.send').click()
  for (const [width, height] of devices) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.scan')).toBeInViewport({ ratio: 0.99 })
    await expect(page.locator('form .primary')).toBeInViewport({ ratio: 0.99 })
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width)
  }
  await page.locator('#code').fill('381 926')
  await expect(page.locator('#code')).toHaveValue('381926')
  await expect(page.locator('form .primary')).toBeEnabled()
})
