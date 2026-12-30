import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

const headers = { 'X-Lumina': 'gallery' }

test('微调、恢复、另存和解除关联不改主体；同配方的两个 ID 仍可单独使用', async ({ page, request }) => {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const prompt = '1.1::artist:cloud::, watercolor, paper texture'
  const res = await request.post('/local/styles', {
    headers,
    data: { name: '云笺', prompt, negative_prompt: 'noise' },
  })
  expect(res.ok()).toBeTruthy()
  await page.goto('/')
  await btn('画风库').click()
  await page.locator('.style-card').filter({ hasText: '云笺' }).getByText('使用画风').click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await field('主体正向词').fill('two birds')
  await field('风格正向词').fill(prompt.replace('1.1', '1.4'))
  await field('反向词').fill('logo')
  await page.getByText('已微调', { exact: true }).click()
  await expect(page.locator('.binding')).toContainText('风格 · 权重')
  await btn('恢复原配方').click()
  await expect(field('风格正向词')).toHaveValue(prompt)
  await expect(field('反向词')).toHaveValue('noise')
  await expect(field('主体正向词')).toHaveValue('two birds')
  await btn('另存为新画风').click()
  await page.getByPlaceholder('可手动命名，也能本地自动建议').fill('云笺副本')
  await btn('保存画风').click()
  await expect(page.locator('.binding-line')).toContainText('云笺副本')
  await page.locator('.binding-line').click()
  await btn('解除关联').click()
  await expect(field('风格正向词')).toHaveValue(prompt)
  await page.reload()
  await btn('生图工坊').click()
  await expect(page.locator('.binding')).toContainText('独立保存')
  await expect(field('反向词')).toHaveValue('noise')
  await btn('画风库').click()
  await expect(page.locator('.style-card').filter({ hasText: '云笺' })).toHaveCount(2)
})

test('仅关联保留实际词；详情复用、拆分、合并及撤销', async ({ page, request }) => {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const create = async (name: string, prompt: string) =>
    (
      await request.post('/local/styles', { headers, data: { name, prompt, negative_prompt: 'blur' } })
    ).json()
  const style = await create('松风水墨', 'ink wash, brushwork')
  const other = await create('松风水墨夜色', 'ink wash, brushwork, blue')
  for (const [n, id] of [1196, 1284, 1199].entries()) {
    const res = await request.post('/local/works', {
      headers,
      multipart: {
        file: {
          name: `${id}.webp`,
          mimeType: 'image/webp',
          buffer: readFileSync(`samples/demo-${id}-thumb.webp`),
        },
        title: `松影${n}`,
        style_id: n === 0 ? style.id : other.id,
        style_prompt: n === 0 ? style.prompt : other.prompt,
        negative_prompt: n === 1 ? 'noise' : 'blur',
        positive_prompt: 'forest',
      },
    })
    expect(res.ok(), await res.text()).toBeTruthy()
  }
  await page.goto('/')
  await btn('查看 松影1').click()
  await btn('编辑').click()
  await btn('从画风库选择').click()
  await expect(btn('仅关联 · 保留原词')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.styles-menu').getByText('松风水墨', { exact: true }).click()
  await expect(page.locator('#style_prompt')).toHaveValue(other.prompt)
  await expect(page.locator('#negative_prompt')).toHaveValue('noise')
  await btn('保存修改').click()
  await expect(page.locator('.editor')).not.toBeAttached()
  await page.keyboard.press('Escape')
  await btn('画风库').click()
  const card = page.locator('.style-card').filter({ has: page.getByText('松风水墨', { exact: true }) })
  await expect(card).toContainText('2 幅作品 · 2 种配方')
  await card.locator('.style-h').click()
  await page.locator('.variant-summary').nth(1).click()
  await expect(page.locator('.variant-body')).toContainText('noise')
  await btn('拆分').click()
  await page.getByPlaceholder('为这组配方取个名字').fill('拆出的松影')
  await btn('确认拆分').click()
  await expect(page.locator('.variant-row')).toHaveCount(1)
  await btn('撤销').click()
  await expect(page.locator('.variant-row')).toHaveCount(2)
  await btn('返回画风库').click()
  await btn('整理画风').click()
  await page.getByRole('combobox', { name: '待合并画风' }).click()
  await page.getByRole('option', { name: /松风水墨夜色/ }).click()
  await page.getByRole('combobox', { name: '保留的主画风' }).click()
  await page.getByRole('option', { name: /松风水墨 ·/ }).click()
  await expect(page.locator('.merge-preview')).toContainText('3 幅作品 · 3 种配方')
  await btn('确认合并').click()
  await expect(card).toContainText('3 幅作品 · 3 种配方')
  await btn('撤销').click()
  await expect(card).toContainText('2 幅作品 · 2 种配方')
  await card.locator('.style-h').click()
  await page.locator('.variant-summary').nth(1).click()
  await btn('复用配方').click()
  await expect(page.getByLabel('反向词', { exact: true })).toHaveValue('noise')
  await expect(page.locator('.binding-line')).toContainText('松风水墨')
})
