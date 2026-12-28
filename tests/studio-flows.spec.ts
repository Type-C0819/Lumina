import { test, expect, type Page } from '@playwright/test'
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const shot = async (page: Page, name: string) => {
  if (process.env.LUMINA_CHECK_LAYOUT) {
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `.work/studio-violet/real-${name}.jpg`, quality: 90 })
  }
}

test('查法典：公共配方、个人动作与新保存的画风在同一弹窗混搭并追加到非空三栏', async ({ page }) => {
  const b = (s: string) => btn(page, s),
    box = (s: string) => page.getByLabel(s, { exact: true }),
    picker = page.locator('.dict-picker')
  await page.goto('/')
  await b('画风库').click()
  await b('新增画风').click()
  await page.getByPlaceholder('可手动命名，也能本地自动建议').fill('青绿淡彩')
  await page.getByPlaceholder('完整粘贴画风正向提示词').fill('light green, watercolor')
  await page.getByPlaceholder('完整粘贴该画风对应的反向提示词；不会拆分或分析').fill('oversaturated')
  await b('保存画风').click()
  await expect(page.getByText('青绿淡彩', { exact: true })).toBeVisible()
  await b('生图工坊').click()
  const fields = ['风格正向词', '主体正向词', '反向词']
  const values = ['canvas', 'landscape', 'blurry']
  for (const [index, label] of fields.entries()) await box(label).fill(values[index])
  await b('作品画廊').click()
  await b('生图工坊').click()
  for (const [index, label] of fields.entries()) await expect(box(label)).toHaveValue(values[index])
  await b('查法典 · 主体正向词').click()
  await picker.locator('.pick-term').first().click()
  const raw = await picker.locator('.combo-output').textContent()
  expect(raw).toBeTruthy()
  await b('我的词库').click()
  await b('新增词条').click()
  await page.getByPlaceholder('例如：原创角色名 / 回眸动作').fill('抬手摘花')
  await page.locator('.personal-form select').selectOption('action')
  await page.locator('.personal-form textarea').first().fill('picking flowers')
  await shot(page, 'entry')
  await b('保存到我的词库').click()
  await picker.locator('.personal-item').filter({ hasText: '抬手摘花' }).getByText('加入组合').click()
  await expect(picker.locator('.combo-output')).toContainText('picking flowers')
  await shot(page, 'personal')
  await b('我的画风').click()
  await picker.locator('.personal-item').filter({ hasText: '青绿淡彩' }).getByText('加入组合').click()
  await shot(page, 'styles')
  await b('分栏填入').click()
  await expect(picker).not.toBeAttached()
  await expect(box(fields[0])).toHaveValue('canvas, light green, watercolor')
  await expect(box(fields[1])).toHaveValue(
    'landscape, ' +
      raw +
      (/[,，]\s*$/.test(raw!) ? (/\s$/.test(raw!) ? '' : ' ') : ', ') +
      'picking flowers'
  )
  await expect(box(fields[2])).toHaveValue('blurry, oversaturated')
  await page.reload()
  await b('生图工坊').click()
  await expect(box(fields[2])).toHaveValue('blurry, oversaturated')
  await page.getByTitle('清空反向词').click()
  await expect(box(fields[2])).toHaveValue('')
  await b('撤销').click()
  await expect(box(fields[2])).toHaveValue('blurry, oversaturated')
})

test('配置多个中转服务：测试草稿不切换，模型搜索、保存与快捷切换相互隔离', async ({ page, request }) => {
  const b = (s: string) => btn(page, s),
    headers = { 'X-Lumina': 'gallery' }
  const config = async () => await (await request.get('/local/generator/config', { headers })).json()
  const orig = await config()
  let tested = 0
  await page.route('**/local/generator/models', (route) => {
    tested++
    const body = route.request().postDataJSON()
    expect(body.api_key).toBe('dummy-local-B')
    return route.fulfill({ json: { models: ['test-alpha', 'test-beta', 'test-gamma'] } })
  })
  await page.goto('/')
  await b('生图工坊').click()
  await page.locator('.studio-service-chip').click()
  await b('新增服务').click()
  await page.getByLabel('服务名称').fill('中转 B')
  await page.getByLabel('服务地址').fill('https://images.example/v1')
  await page.locator('.studio-secret-row input').fill('dummy-local-B')
  await b('测试连接').click()
  await expect(page.locator('.svc-models button')).toHaveCount(3)
  expect(await config()).toEqual(orig)
  await b('test-beta').click()
  await shot(page, 'services')
  await page.setViewportSize({ width: 360, height: 740 })
  await shot(page, 'mobile-service')
  expect(
    await page.locator('.service-sheet').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  ).toBe(true)
  await page.setViewportSize({ width: 1380, height: 880 })
  await page.getByLabel('搜索模型').fill('bet')
  await expect(page.locator('.svc-models button')).toHaveCount(1)
  await b('保存配置').click()
  await expect(page.locator('.studio-service-chip')).toContainText('test-beta')
  const second = await config()
  expect(second.active).not.toEqual(orig.active)
  expect(JSON.stringify(second)).not.toContain('dummy-local')
  await page.locator('.quick-service select').selectOption(orig.active)
  await expect
    .poll(config)
    .toEqual({
      ...second,
      active: orig.active,
      model: orig.model,
      base_url: orig.base_url,
      protocol: orig.protocol,
      api_key_configured: orig.api_key_configured,
      response_format: orig.response_format,
    })
  await page.locator('.quick-service select').selectOption(second.active)
  await expect(page.locator('.studio-service-chip')).toContainText('test-beta')
  await page.locator('.studio-service-chip').click()
  await expect(page.locator('.studio-secret-row input')).toHaveValue('')
  page.once('dialog', (d) => d.accept())
  await b('删除服务').click()
  await expect.poll(config).toEqual(orig)
  expect(tested).toBe(1)
})
