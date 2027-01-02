import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

test('设置图片下载目录、直接保存原图、同名避让和恢复默认', async ({ page, request }, info) => {
  const folder = info.outputPath('我的图片')
  mkdirSync(folder, { recursive: true })
  const headers = { 'X-Lumina': 'gallery' }
  const original = await (await request.get('/local/snapshot', { headers })).json()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const input = page.getByLabel('图片下载目录', { exact: true })
  try {
    await request.post('/local/demo/show', { headers })
    // Exercise the WebView2 message bridge without opening a native OS dialog.
    await page.addInitScript((path) => {
      const webview = new EventTarget()
      Object.assign(webview, {
        postMessage: (action: string) => {
          if (action === 'lumina:choose-download-folder') {
            webview.dispatchEvent(new MessageEvent('message', { data: { downloadFolder: path } }))
          }
        },
      })
      Object.assign((window as Window & { chrome: object }).chrome, { webview })
    }, folder)
    await page.goto('/#desktop')
    await button('设置').click()
    await expect(input).toHaveValue('')
    if (process.env.LUMINA_DOWNLOAD_SCREEN) {
      await page.locator('.settings .panel').screenshot({ path: '.work/download-pref.png', animations: 'disabled' })
    }
    await button('选择文件夹').click()
    await expect(input).toHaveValue(folder)
    await button('保存路径').click()
    await expect(button('恢复默认')).toBeVisible()
    await page.goto('/')
    await page.reload()
    await button('设置').click()
    await expect(input).toHaveValue(folder)
    await expect(button('选择文件夹')).toHaveCount(0)
    await input.fill('relative')
    await button('保存路径').click()
    await expect(page.getByText('请输入本机文件夹的完整路径')).toBeVisible()
    await page.keyboard.press('Escape')
    await button('查看作品').click()
    const title = await page.locator('.work-title h2').innerText()
    const src = await page.locator('.viewer .stage img[src$="/original"]').getAttribute('src')
    const raw = await (await request.get(src!)).body()
    for (const suffix of ['', ' (1)']) {
      await button('下载原图').click()
      const name = `${title}${suffix}.webp`
      await expect(page.getByText(`图片已保存：${name}`, { exact: true })).toBeVisible()
      expect(readFileSync(join(folder, name)).equals(raw)).toBeTruthy()
    }
    await page.keyboard.press('Escape')
    await button('设置').click()
    await button('恢复默认').click()
    await expect(input).toHaveValue('')
    await page.keyboard.press('Escape')
    await button('查看作品').click()
    const download = page.waitForEvent('download')
    await page.getByRole('link', { name: '下载原图' }).click()
    expect((await download).suggestedFilename()).toBe(`${title}.webp`)
    expect(readdirSync(folder)).toHaveLength(2)
  } finally {
    await request.post('/local/download-dir', { headers, data: { path: original.download_dir } })
    await request.post('/local/demo/' + original.demo, { headers })
  }
})
