import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

test('工作模式：跨页隐藏作品和书签，刷新保留，退出后恢复', async ({ page, context }) => {
  const headers = { 'X-Lumina': 'gallery' }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const mode = button('工作模式')
  const title = '工作模式测试画作'
  const upload = await page.request.post('/local/works', {
    headers,
    multipart: {
      file: {
        name: 'work-mode.webp',
        mimeType: 'image/webp',
        buffer: Buffer.concat([readFileSync('samples/demo-1457.webp'), Buffer.from('work-mode')]),
      },
      title,
      favorite: 'true',
      tags: 'NSFW',
      style_prompt: 'work-mode-test',
    },
  })
  expect(upload.ok()).toBeTruthy()
  const { id } = await upload.json()
  const catalog = await page.request.post('/local/lexicon/search', {
    headers,
    data: { kind: 'adult', limit: 1 },
  })
  const [term] = (await catalog.json()).items
  await page.goto('/')
  await page.evaluate((uid) => localStorage.setItem('lumina:bookmarks', JSON.stringify([uid])), term.uid)
  await page.reload()
  const other = await context.newPage()
  await other.goto('/')
  const image = other.locator(`img[src*="/${id}/"]`).first()
  await expect(image).toBeAttached()
  await button('提示词典').click()
  await button('我的书签').click()
  await expect(page.locator('.term-main b')).toHaveText([term.title])
  await page.locator('.pick-term').first().click()
  await expect(page.locator('.mix-orb b')).toHaveText('1')
  await mode.click()
  await expect(mode).toHaveAttribute('aria-pressed', 'true')
  await expect(image).not.toBeAttached()
  await expect(button('我的书签')).toBeVisible({ timeout: 30000 })
  await expect(button('成人向')).toHaveCount(0)
  await expect(page.locator('.mix-orb b')).not.toBeAttached()
  await expect(page.locator('.pick-term[aria-pressed=true]')).toHaveCount(0)
  await button('我的书签').click()
  await expect(page.locator('.result-heading small')).toHaveText('0')
  await page.reload()
  await expect(mode).toHaveAttribute('aria-pressed', 'true')
  await button('我的收藏').click()
  await expect(page.locator(`img[src*="/${id}/"]`)).toHaveCount(0)
  await mode.click()
  await button('取消').click()
  await expect(mode).toHaveAttribute('aria-pressed', 'true')
  await mode.click()
  await button('退出工作模式').click()
  await expect(mode).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.mix-orb b')).toHaveText('1')
  await expect(image).toBeAttached()
  await button('提示词典').click()
  await button('我的书签').click()
  await expect(page.locator('.term-main b')).toHaveText([term.title])
  await button('设置').click()
  await page.getByRole('switch', { name: /工作模式/ }).click()
  await expect(mode).toHaveAttribute('aria-pressed', 'true')
  await page.request.post('/local/work-mode/off', { headers })
  for (const action of ['trash', 'purge']) {
    await page.request.post('/local/change', { headers, data: { action, ids: [id] } })
  }
})
