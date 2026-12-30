import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

test('工坊记录、编辑入库、下载与复制原尺寸图片', async ({ page, request }) => {
  page.setDefaultTimeout(7000)
  // Distinct from the import fixtures in titles.spec.ts (the suite shares a test gallery).
  const images = [1466, 1223, 1199].map((id) => readFileSync(`samples/demo-${id}.webp`))
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  let sends = 0
  const relay = createServer(async (req, res) => {
    // Consume the POST before closing the local response socket. On Windows,
    // leaving unread bytes can reset an otherwise valid multi-image transfer.
    for await (const chunk of req) void chunk
    if (req.method !== 'POST' || req.url !== '/v1/images/generations') {
      res.writeHead(404).end()
      return
    }
    sends++
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ data: images.map((img) => ({ b64_json: img.toString('base64') })) }))
  })
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve))
  try {
    const headers = { 'X-Lumina': 'gallery' }
    const snapshot = async () =>
      (await (await request.get('/local/snapshot', { headers })).json()).works as {
        title: string
        source: string
        width: number
        height: number
      }[]
    const config = await request.post('/local/generator/config', {
      headers,
      data: {
        base_url: `http://127.0.0.1:${(relay.address() as AddressInfo).port}/v1`,
        protocol: 'openai',
        api_key: 'test-only',
        model: 'studio-test',
      },
    })
    expect(config.ok()).toBeTruthy()
    // Inspect the actual native ClipboardItem without overwriting the user's clipboard.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          write: async ([item]: ClipboardItem[]) => {
            const blob = await item.getType('image/png')
            const bitmap = await createImageBitmap(blob)
            document.documentElement.dataset.copied = `${blob.type}:${bitmap.width}x${bitmap.height}`
            bitmap.close()
          },
        },
      })
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const editor = page.getByRole('dialog', { name: '添加作品' })
    const history = page.getByRole('dialog', { name: '生图历史' })
    const shot = async (name: string) => {
      if (!process.env.LUMINA_HISTORY_SCREEN) return
      await page.evaluate(async () => {
        await document.fonts.ready
        await Promise.all(
          [...document.images]
            .filter((img) => img.loading !== 'lazy' || img.complete)
            .map((img) => img.decode())
        )
        await Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .map((a) => a.finished.catch(() => {}))
        )
      })
      await page.screenshot({ path: `.work/history-${name}.jpg`, quality: 88 })
    }
    await page.goto('/')
    await button('生图工坊').click()
    await page.getByLabel('主体正向词', { exact: true }).fill('first unfinished batch')
    await page.getByLabel('反向词', { exact: true }).fill('blur')
    const canvas = page.getByRole('combobox', { name: '画布尺寸' })
    await canvas.click()
    await page.getByRole('option', { name: '3:4 896 × 1152' }).click()
    await page.locator('.studio-output').getByRole('button', { name: '3' }).click()
    await page.getByRole('button', { name: '开始生成候选图' }).click()
    await expect(page.locator('.studio-preview-heading')).toContainText('已记入生图历史')
    await expect(page.locator('.studio-preview-image-trigger img')).toHaveCount(3)
    const strip = page.locator('.filmstrip')
    const filter = page.getByRole('combobox', { name: '筛选生图历史' })
    await expect(strip).toBeHidden()
    await expect(filter).not.toBeAttached()
    await expect(button('展开历史')).toHaveAttribute('aria-expanded', 'false')
    await shot('folded')
    const stage = page.locator('.studio-preview-stage')
    const tall = (await stage.boundingBox())!.height
    await button('展开历史').click()
    await expect(strip).toBeVisible()
    await expect.poll(async () => (await stage.boundingBox())!.height).toBeLessThan(tall - 65)
    await filter.click()
    await expect(page.getByRole('listbox', { name: '筛选生图历史' })).toHaveAttribute('data-side', 'top')
    await shot('filter')
    await page.getByRole('option', { name: '已入画廊' }).click()
    await expect(strip).toContainText('没有符合条件的记录')
    await filter.click()
    await page.getByRole('option', { name: '未入画廊' }).click()
    await expect(strip.locator('button')).toHaveCount(3)
    await button('收起历史').click()
    await expect(strip).toBeHidden()
    await expect.poll(async () => (await stage.boundingBox())!.height).toBe(tall)
    await button('展开历史').click()
    await expect(filter).toHaveText('未入画廊')
    await filter.press('Home')
    await filter.press('Enter')
    await expect(filter).toHaveText('全部记录')
    await expect(strip.locator('button')).toHaveCount(3)
    await button('横竖互换').click()
    await expect(canvas).toContainText('1152 × 896')
    await page.getByLabel('主体正向词', { exact: true }).fill('quiet hillside, late afternoon')
    await button('开始生成候选图').click()
    await expect(strip.locator('button')).toHaveCount(6)
    await page.setViewportSize({ width: 900, height: 780 })
    await strip.hover()
    await page.mouse.wheel(0, 280)
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    await button('收起历史').click()
    await expect(strip).toBeHidden()
    await button('展开历史').click()
    await expect(strip).toBeVisible()
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    await strip.locator('button').last().click()
    await expect(history.locator('.history-info')).toContainText('first unfinished batch')
    await history.getByRole('button', { name: '主体加入组装器' }).click()
    await history.getByRole('button', { name: '提示词组装器', exact: true }).click()
    await expect(history.locator('.dial-body')).toContainText('first unfinished batch')
    await page.keyboard.press('Escape')
    await history.getByRole('button', { name: '复用参数' }).click()
    await expect(canvas).toContainText('896 × 1152')
    await expect(page.locator('.studio-count [aria-pressed=true]')).toHaveText('3')
    await button('高级参数').click()
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    await page.setViewportSize({ width: 1380, height: 880 })
    const original = page.locator('.studio-preview-image-trigger img').first()
    await expect(original).toBeVisible()
    const [w, h] = await original.evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      return [img.naturalWidth, img.naturalHeight]
    })
    expect(
      await original.evaluate((img) => img.clientHeight <= img.parentElement!.clientHeight)
    ).toBeTruthy()
    if (process.env.LUMINA_HISTORY_SCREEN) {
      await page.setViewportSize({ width: 1580, height: 1120 })
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      await shot('preview')
      await page.setViewportSize({ width: 1380, height: 880 })
    }
    // The copy toolbar follows the hovered candidate, including after a viewport resize.
    await original.hover()
    await page.locator('.result-cell').first().getByRole('button', { name: '复制图片' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-copied', `image/png:${w}x${h}`)
    await button('查看候选图 2').click()
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('link', { name: '保存到本地' }).click()
    const download = await downloadEvent
    expect(download.suggestedFilename()).toMatch(/-2\.webp$/)
    expect(readFileSync(await download.path()).equals(images[1])).toBeTruthy()
    await button('多图对比').click()
    await button('取消保留候选图 3').click()
    await page.getByLabel('主体正向词', { exact: true }).fill('new text after generating')
    await button('保存选中 · 2').click()
    await expect(editor).toBeVisible()
    await expect(editor.getByLabel('作品标题')).toHaveValue('')
    await expect(editor.getByLabel('正面提示词', { exact: true })).toHaveValue(
      'quiet hillside, late afternoon'
    )
    await button('取消').click()
    await expect(editor).not.toBeVisible()
    expect((await snapshot()).some((w) => w.title === '历史测试 A')).toBeFalsy()
    await button('保存选中 · 2').click()
    await button('保存 2 幅').click()
    await expect(editor).toBeVisible()
    await editor.getByLabel('作品标题').fill('历史测试 A')
    await editor.getByLabel('风格提示词', { exact: true }).fill('soft brushwork')
    await editor.getByLabel('角色名', { exact: true }).fill('秋岚')
    await editor.getByRole('button', { name: '待保存图片 2' }).click()
    await editor.getByLabel('作品标题').fill('历史测试 B')
    await shot('editor')
    await button('保存 2 幅').click()
    await expect(editor).not.toBeVisible()
    await expect(page.locator('.studio-preview-stage')).toHaveCount(0)
    expect(
      (await snapshot()).filter((w) => w.title.startsWith('历史测试') && w.source === 'generated')
    ).toHaveLength(2)
    await page.reload()
    await button('生图工坊').click()
    await expect(strip).toBeHidden()
    await button('生图历史').click()
    await expect(history.locator('.history-grid button')).toHaveCount(6)
    await expect(history.locator('.history-saved')).toBeVisible()
    await history.locator('.history-grid button').nth(2).click()
    await expect(history.getByRole('button', { name: '保存到画廊' })).toBeVisible()
    await shot('desktop')
    await page.setViewportSize({ width: 390, height: 844 })
    await shot('mobile')
    expect(await history.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBeTruthy()
    await page.setViewportSize({ width: 1380, height: 880 })
    await button('保存到画廊').click()
    await editor.getByLabel('作品标题').fill('历史测试 C')
    await button('保存作品').click()
    await expect(editor).not.toBeVisible()
    await expect(history.locator('.history-saved')).toBeVisible()
    await button('删除这条历史').click()
    await button('删除历史').click()
    await expect(history.locator('.history-grid button')).toHaveCount(5)
    await history.getByRole('button', { name: /已入画廊/ }).click()
    await expect(history.locator('.history-grid button')).toHaveCount(3)
    await button('带回提示词').click()
    await expect(page.getByLabel('主体正向词', { exact: true })).toHaveValue(
      'quiet hillside, late afternoon'
    )
    await button('作品画廊').click()
    const tile = page.locator('.tile').filter({ hasText: '历史测试 A' }).first()
    const copy = tile.getByRole('button', { name: '复制图片' })
    for (const width of [390, 1380]) {
      await page.setViewportSize({ width, height: 880 })
      await tile.hover()
      await expect(tile.getByRole('button', { name: '复制风格提示词' })).toHaveCount(0)
      const card = (await tile.boundingBox())!
      const icon = (await copy.boundingBox())!
      expect(icon.x).toBeGreaterThan(card.x + card.width / 2)
      expect(icon.y).toBeGreaterThan(card.y + card.height / 2)
      await page.evaluate(() => delete document.documentElement.dataset.copied)
      await copy.click()
      await expect(page.locator('html')).toHaveAttribute('data-copied', `image/png:${w}x${h}`)
      await expect(page.locator('.viewer')).not.toBeVisible()
    }
    await tile.locator('.picture').click()
    await page.evaluate(() => delete document.documentElement.dataset.copied)
    await page.locator('.viewer .image-copy').click()
    await expect(page.locator('html')).toHaveAttribute('data-copied', `image/png:${w}x${h}`)
    expect(errors).toEqual([])
    expect(sends).toBe(2)
  } finally {
    relay.close()
  }
})
