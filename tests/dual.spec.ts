import { expect, test, type Page } from '@playwright/test'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })

test('桌面与浏览器使用独立存储，同步图库和工作模式，不共用桌面命令', async ({ browser, page }) => {
  page.setDefaultTimeout(7000)
  const desktop = await browser.newPage()
  desktop.setDefaultTimeout(7000)
  const headers = { 'X-Lumina': 'gallery' }
  const snapshot = await (await page.request.get('/local/snapshot', { headers })).json()
  try {
    // Two browser contexts have no shared localStorage or BroadcastChannel.
    await desktop.addInitScript(() => {
      Object.assign((window as Window & { chrome: object }).chrome, {
        webview: { postMessage: (value: string) => sessionStorage.setItem('action', value) },
      })
    })
    await page.goto('/#desktop')
    await desktop.goto(page.url())
    await button(page, '设置').click()
    await expect(button(page, '画廊偏好')).toBeVisible()
    await expect(button(page, '桌面应用')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(button(desktop, '设置')).toBeVisible()
    await desktop.keyboard.press('Control+,')
    await button(desktop, '桌面应用').click()
    await button(desktop, '打开网页版').click()
    expect(await desktop.evaluate(() => sessionStorage.getItem('action'))).toBe('lumina:browser')
    await desktop.keyboard.press('Escape')
    await expect(desktop.getByRole('dialog')).toHaveCount(0)
    await desktop.keyboard.press('Control+3')
    await expect(button(desktop, '我的收藏')).toHaveAttribute('aria-current', 'page')
    const chooser = desktop.waitForEvent('filechooser')
    await desktop.keyboard.press('Control+1')
    await expect(button(desktop, '作品画廊')).toHaveAttribute('aria-current', 'page')
    await desktop.keyboard.press('Control+o')
    await (await chooser).setFiles([])
    await button(page, '设置').click()
    await button(page, '隐藏').click()
    await expect(desktop.locator('.heading .count')).toHaveText('0')
    await button(page, '始终显示').click()
    await expect(desktop.locator('.heading .count')).toHaveText('24')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await button(desktop, '工作模式').click()
    await expect(button(page, '工作模式')).toHaveAttribute('aria-pressed', 'true')
  } finally {
    await desktop.close()
    await page.request.post('/local/work-mode/' + (snapshot.work_mode ? 'on' : 'off'), { headers })
    await page.request.post('/local/demo/' + snapshot.demo, { headers })
  }
})
