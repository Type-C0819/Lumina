import { test, expect, type Page } from '@playwright/test'
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const shot = async (page: Page, name: string) => {
  if (process.env.LUMINA_CHECK_LAYOUT) {
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `.work/studio-violet/real-${name}.jpg`, quality: 90 })
  }
}

test('画风库送组装器，查法典弹窗仅组合公共配方与个人词条，分别追加到工坊', async ({ page }) => {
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
  await page
    .locator('.style-card')
    .filter({ hasText: '青绿淡彩' })
    .getByTitle('画风与反向词加入组装器')
    .click()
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
  const kind = page.getByRole('combobox', { name: '分类' })
  await kind.click()
  await shot(page, 'categories')
  await kind.press('Escape')
  await expect(page.locator('.entry-dialog')).toBeVisible()
  await expect(page.getByRole('listbox', { name: '分类' })).not.toBeAttached()
  await kind.click()
  await page.getByRole('option', { name: '动作' }).click()
  await expect(page.getByText('默认组装位置')).not.toBeAttached()
  await expect(page.locator('.personal-form textarea[data-prompt-slot]')).toHaveCount(1)
  await page.getByLabel('正向提示词', { exact: true }).fill('temporary')
  await page.getByTitle('清空词条提示词').click()
  await expect(b('保存到我的词库')).toBeDisabled()
  await page.getByLabel('正向提示词', { exact: true }).fill('picking flowers')
  await shot(page, 'entry')
  await b('保存到我的词库').click()
  await picker.locator('.personal-item').filter({ hasText: '抬手摘花' }).getByText('加入组合').click()
  await expect(picker.locator('.combo-output')).toContainText('picking flowers')
  await shot(page, 'personal')
  await expect(b('我的画风')).not.toBeAttached()
  await b('追加到正面').click()
  await expect(box(fields[0])).toHaveValue('canvas')
  await expect(box(fields[2])).toHaveValue('blurry')
  await b('查法典 · 风格正向词').click()
  await b('填入当前方案').click()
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
  const editor = page.getByRole('combobox', { name: '编辑服务' })
  await editor.click()
  await expect(page.getByRole('option', { selected: true })).toContainText('使用中')
  await shot(page, 'service-select')
  await editor.press('Escape')
  await expect(editor).toBeFocused()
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
  const quick = page.getByRole('combobox', { name: '当前服务' })
  await quick.click()
  await page
    .getByRole('option', {
      name: orig.profiles.find((p: { id: string }) => p.id === orig.active).name,
      exact: true,
    })
    .click()
  await expect.poll(config).toEqual({
    ...second,
    active: orig.active,
    model: orig.model,
    base_url: orig.base_url,
    protocol: orig.protocol,
    api_key_configured: orig.api_key_configured,
    response_format: orig.response_format,
  })
  await quick.click()
  await page.getByRole('option', { name: '中转 B', exact: true }).click()
  await expect(page.locator('.studio-service-chip')).toContainText('test-beta')
  await page.locator('.studio-service-chip').click()
  await expect(page.locator('.studio-secret-row input')).toHaveValue('')
  await editor.click()
  await shot(page, 'multi-service-select')
  await editor.press('Home')
  await editor.press('Enter')
  await expect(editor).not.toContainText('中转 B')
  await editor.click()
  await page.getByRole('option', { name: /中转 B/ }).click()
  await expect(editor).toContainText('中转 B')
  page.once('dialog', (d) => d.accept())
  await b('删除服务').click()
  await expect.poll(config).toEqual(orig)
  expect(tested).toBe(1)
})

test('画布浮层展示 13 种尺寸，支持预览、翻转、键盘、快捷键隔离及窄屏', async ({ page }) => {
  await page.route('**/local/generator/config', (route) =>
    route.fulfill({
      json: {
        base_url: 'https://images.example/v1',
        model: 'mock',
        protocol: 'novelai',
        response_format: 'auto',
        api_key_configured: true,
      },
    })
  )
  await page.goto('/')
  await btn(page, '生图工坊').click()
  await expect(page.locator('.studio-service-chip')).toContainText('mock')
  const size = page.getByRole('combobox', { name: '画布尺寸' })
  const menu = page.getByRole('listbox', { name: '画布尺寸' })
  const flip = btn(page, '横竖互换')
  await expect(flip).toBeDisabled()
  await size.press('Space')
  await expect(menu).toHaveAttribute('data-side', 'top')
  await expect(menu.getByRole('option', { name: '自动' })).not.toBeAttached()
  const tiles = menu.getByRole('option')
  await expect(tiles).toHaveCount(13)
  const labels = await tiles.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')))
  expect(new Set(labels).size).toBe(13)
  for (const label of labels) {
    const [, w, h] = label!.match(/(\d+) × (\d+)$/)!.map(Number)
    expect((w % 64) + (h % 64)).toBe(0)
    expect(w * h).toBeLessThanOrEqual(1024 * 1024)
  }
  const portrait = menu.getByRole('option', { name: '3:4 896 × 1152' })
  await portrait.hover()
  await expect(menu.locator('.canvas-detail')).toContainText('896 × 1152')
  await expect(size).toContainText('1024 × 1024')
  await shot(page, 'size-select')
  await portrait.click()
  await expect(menu).not.toBeAttached()
  await expect(size).toContainText('896 × 1152')
  await flip.click()
  await expect(size).toContainText('4:3')
  await expect(size).toContainText('1152 × 896')
  await shot(page, 'size-closed')
  await size.press('End')
  await size.press('ArrowDown')
  await size.press('Enter')
  await expect(size).toContainText('1728 × 576')
  await size.press('ArrowUp')
  await size.press('ArrowUp')
  await size.press('ArrowLeft')
  await size.press('Enter')
  await expect(size).toContainText('640 × 1472')
  await btn(page, '提示词组装器').click()
  await size.click()
  await size.press('Escape')
  await expect(page.locator('.mix-dial')).toBeVisible()
  await expect(size).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Escape')
  await expect(page.locator('.mix-dial')).not.toBeAttached()
  await size.click()
  await page.locator('.studio-preview-heading').click()
  await expect(size).toHaveAttribute('aria-expanded', 'false')
  await page.setViewportSize({ width: 320, height: 660 })
  await size.click()
  await expect(menu).toBeInViewport({ ratio: 0.99 })
  expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await shot(page, 'size-narrow')
  await menu.getByRole('option', { name: '21:9 1472 × 640' }).click()
  await expect(size).toContainText('1472 × 640')
  for (const width of [1240, 1024, 390, 350, 320]) {
    await page.setViewportSize({ width, height: 660 })
    expect(
      await size.locator('.canvas-caption').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      `width: ${width}`
    ).toBe(true)
  }
  await btn(page, '展开历史').click()
  await expect(page.locator('.filmstrip')).toBeVisible()
  const filter = page.getByRole('combobox', { name: '筛选生图历史' })
  await filter.click()
  await expect(page.getByRole('listbox', { name: '筛选生图历史' })).toBeInViewport({ ratio: 0.99 })
  await shot(page, 'mobile-history-select')
  await filter.press('Tab')
  await expect(filter).toHaveAttribute('aria-expanded', 'false')
  await btn(page, '收起历史').click()
  await expect(page.locator('.filmstrip')).toBeHidden()
  expect(await page.locator('.reel').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('兼容服务保留自动，切换到 NovelAI 后回到方图；选择尺寸不会触发生图', async ({ page }) => {
  let protocol = 'openai'
  const requests: string[] = []
  await page.route('**/local/generator/config', (route) =>
    route.fulfill({
      json: { protocol, base_url: 'https://images.example', model: protocol, api_key_configured: true },
    })
  )
  await page.route('**/local/generator/generate', (route) => {
    requests.push(route.request().postDataJSON().size)
    return route.fulfill({ status: 422, json: { detail: '只检查本地请求' } })
  })
  await page.goto('/')
  await btn(page, '生图工坊').click()
  const size = page.getByRole('combobox', { name: '画布尺寸' })
  await expect(page.locator('.studio-service-chip')).toContainText('openai')
  await size.click()
  await page.getByRole('option', { name: '自动' }).click()
  await expect(size).toContainText('自动')
  await expect(btn(page, '横竖互换')).toBeDisabled()
  await btn(page, '作品画廊').click()
  protocol = 'novelai'
  await btn(page, '生图工坊').click()
  await expect(page.locator('.studio-service-chip')).toContainText('novelai')
  await expect(size).toContainText('1024 × 1024')
  await page.getByLabel('主体正向词', { exact: true }).fill('portrait')
  await size.click()
  await page.getByRole('option', { name: '1:2 704 × 1408' }).click()
  await btn(page, '横竖互换').click()
  expect(requests).toEqual([])
  await btn(page, '开始生成候选图').click()
  await expect.poll(() => requests).toEqual(['1408x704'])
})

test.describe('窄屏触控画布', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 740 } })
  test('横竖图分行显示，点击直接选中并收起', async ({ page }) => {
    await page.goto('/')
    await btn(page, '生图工坊').tap()
    const size = page.getByRole('combobox', { name: '画布尺寸' })
    await size.evaluate((node) => node.scrollIntoView({ block: 'end' }))
    await size.tap()
    const menu = page.getByRole('listbox', { name: '画布尺寸' })
    await expect(menu).toBeInViewport({ ratio: 0.99 })
    expect(await menu.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
    await shot(page, 'size-touch')
    await menu.getByRole('option', { name: '3:1 1728 × 576' }).tap()
    await expect(size).toContainText('1728 × 576')
    await expect(menu).not.toBeAttached()
    await btn(page, '横竖互换').tap()
    await expect(size).toContainText('576 × 1728')
  })
})
