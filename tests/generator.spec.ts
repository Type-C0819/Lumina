import { test, expect } from '@playwright/test'

test('提交响应丢失时只查本机状态，刷新工坊能取回同一批候选图', async ({ page }) => {
  let requests = 0
  let ready = false
  await page.route('**/local/generator/config', (route) => route.fulfill({ json: {
    base_url: 'https://images.example/v1', model: 'mock', protocol: 'openai', response_format: 'auto', api_key_configured: true,
  } }))
  await page.route('**/local/generator/generate', (route) => {
    requests++
    return route.abort('connectionreset')
  })
  await page.route('**/local/generator/status', (route) => route.fulfill({ json: !requests ? { state: 'idle' }
    : ready ? { state: 'ready', preview_id: 'recovered', previews: [{ index: 0, seed: 47 }] }
      : { state: 'running', elapsed: 12, received: 123 } }))
  await page.route('**/local/image/generator-preview/recovered/0', (route) => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="50"/>',
  }))
  await page.goto('/')
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()
  await page.getByLabel('主体正向词', {exact:true}).fill('sunrise')
  await page.getByRole('button', { name: '开始生成候选图' }).click()
  await expect(page.locator('.studio-preview-empty')).toContainText('已收到 123 字节')
  await expect(page.locator('.studio-generate')).toBeDisabled()
  await page.reload()
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()
  await expect(page.locator('.studio-preview-empty')).toContainText('已用 12 秒')
  ready = true
  await expect(page.getByRole('button', { name: '放大查看候选图 1' })).toBeVisible()
  await expect(page.locator('.studio-preview-seed')).toContainText('47')
  expect(requests).toBe(1)
})

test('已中断的任务保留错误，取消二次付费确认不会提交', async ({ page }) => {
  let requests = 0
  await page.route('**/local/generator/config', (route) => route.fulfill({ json: {
    base_url: 'https://images.example/v1', model: 'mock', protocol: 'openai', response_format: 'auto', api_key_configured: true,
  } }))
  await page.route('**/local/generator/status', (route) => route.fulfill({ json: { state: 'failed', detail: '数据传输中断，已收到 512 字节' } }))
  await page.route('**/local/generator/generate', (route) => { requests++; return route.abort() })
  await page.goto('/')
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('已收到 512 字节')
  await page.getByLabel('主体正向词', {exact:true}).fill('sunrise')
  const dialog = page.waitForEvent('dialog')
  const click = page.getByRole('button', { name: '开始生成候选图' }).click()
  const confirm = await dialog
  expect(confirm.message()).toContain('扣费')
  await confirm.dismiss()
  await click
  await expect(page.getByRole('alert')).toContainText('已收到 512 字节')
  expect(requests).toBe(0)
})

test('生图工坊、我的词库与联动角色出现', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/')
  await page.getByRole('button', { name: '提示词典', exact: true }).click()
  await expect(page.getByRole('button', { name: '公共法典' })).toBeVisible()
  await page.getByRole('button', { name: '我的词库' }).click()
  await page.getByRole('button', { name: '新增词条' }).click()
  await page.getByPlaceholder('例如：原创角色名 / 回眸动作').fill('验收角色')
  await page.getByRole('combobox', { name: '分类' }).click()
  await page.getByRole('option', { name: '原创角色' }).click()
  await page.locator('.personal-form textarea').first().fill('silver hair, green eyes')
  await page.getByRole('button', { name: '保存到我的词库' }).click()
  await expect(page.getByText('验收角色', { exact: true })).toBeVisible()
  const insert = page.locator('.personal-item').filter({ hasText: '验收角色' }).getByRole('combobox')
  for (const name of ['正面', '正面', '负面']) {
    await insert.click()
    await page.getByRole('option', { name, exact: true }).click()
    await expect(insert).toHaveText('指定槽位')
  }
  await page.getByRole('button', { name: '打开组装器' }).click()
  await expect(page.locator('.mix-section small')).toHaveText(['0', '2', '1'])
  await page.getByTitle('收起组装器').click()
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()
  await expect(page.getByRole('heading', { name: '生图工坊', exact: true })).toBeVisible()
  await expect(page.locator('.studio-picker-trigger').nth(1)).toContainText('选择角色')
  await expect(page.locator('.studio-prompt-tools select')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '开始生成候选图' })).toBeVisible()
})

test('画风预设同时编辑正向词与绑定反向词', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '画风库', exact: true }).click()
  await page.getByRole('button', { name: '新增画风', exact: true }).click()
  await page.getByPlaceholder('可手动命名，也能本地自动建议').fill('验收水彩')
  await page.getByPlaceholder('完整粘贴画风正向提示词').fill('watercolor, soft light')
  await page.getByPlaceholder('完整粘贴该画风对应的反向提示词；不会拆分或分析').fill('low quality, blurry')
  await page.getByRole('button', { name: '保存画风' }).click()
  await expect(page.getByText('验收水彩', { exact: true })).toBeVisible()
  await page.evaluate(async () => {
    const response = await fetch('/local/styles', {
      method: 'POST',
      headers: { 'X-Lumina': 'gallery', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '验收水彩', prompt: 'watercolor, soft light', negative_prompt: 'low quality, artifacts' }),
    })
    if (!response.ok) throw new Error('创建第二套画风失败')
  })
  await page.reload()
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()
  const stylePicker = page.locator('.studio-picker-trigger').first()
  await stylePicker.click()
  const sameNameStyles = page.getByRole('option').filter({ hasText: '验收水彩' })
  await expect(sameNameStyles).toHaveCount(2)
  const labels = await sameNameStyles.allTextContents()
  expect(labels[0]).not.toBe(labels[1])
  await sameNameStyles.filter({ hasText: 'low quality, blurr' }).click()
  await expect(page.getByLabel('风格正向词', {exact:true})).toHaveValue('watercolor, soft light')
  await expect(page.getByLabel('反向词', {exact:true})).toHaveValue('low quality, blurry')
})

test('设置页展示可复制的本机 MCP stdio 配置', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: 'MCP 接入', exact: true }).click()
  await expect(page.locator('.mcp-config')).toContainText('mcpServers')
  await expect(page.locator('.mcp-config')).toContainText('--mcp')
  await expect(page.getByText('generate_image', { exact: true })).toBeVisible()
})


test('生图工坊使用可搜索的画风选择器，重复组合不会堆成原生下拉长列表', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()
  await expect(page.locator('.studio-prompt-tools select')).toHaveCount(0)
  await expect(page.locator('.studio-service-chip')).toContainText('连接图片服务')
  const style = page.locator('.studio-picker-trigger').first()
  await style.click()
  await expect(page.getByRole('listbox', { name: '绑定画风' })).toBeVisible()
  await expect(page.locator('.picker-search input')).toBeVisible()
})

test('Langbai NovelAI API Key 可保存且不会回传到页面配置', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()
  await page.getByRole('button', { name: '连接图片服务' }).click()
  await page.getByRole('button', { name: /NovelAI 中转/ }).click()
  await expect(page.getByLabel('服务地址')).toHaveValue('https://nai.langbai.cc')
  await page.locator('.studio-secret-row input').fill('local-test-relay-key')
  await page.getByLabel('模型 ID').fill('nai-diffusion-4-5-full')
  await page.getByRole('button', { name: '保存配置', exact: true }).click()
  await expect(page.locator('.studio-service-chip')).toContainText('NovelAI 中转已配置')
  const config = await page.evaluate(async () => (await fetch('/local/generator/config', { headers: { 'X-Lumina': 'gallery' } })).json())
  expect(config.protocol).toBe('novelai')
  expect(config.base_url).toBe('https://nai.langbai.cc')
  expect(config.api_key_configured).toBe(true)
  expect(config.api_key).toBeUndefined()
})



test('工坊采用创作与预览双栏，候选图可放大且服务配置更宽', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 })
  await page.route('**/local/generator/config', (route) => route.fulfill({ json: {
    base_url: 'https://images.example/v1', model: 'mock-diffusion', protocol: 'openai',
    response_format: 'auto', api_key_configured: true,
  } }))
  await page.route('**/local/generator/generate', (route) => route.fulfill({ json: {
    preview_id: 'layout-preview', previews: [{ index: 0, seed: 41 }, { index: 1, seed: 42 }],
  } }))
  await page.route('**/local/image/generator-preview/layout-preview/*', (route) => route.fulfill({
    status: 200, contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 800"><rect width="640" height="800" fill="#6f6485"/><circle cx="320" cy="400" r="180" fill="#e9c2ad"/></svg>',
  }))
  await page.goto('/')
  await page.getByRole('button', { name: '生图工坊', exact: true }).click()

  const composer = page.locator('.studio-composer')
  const preview = page.locator('.studio-preview-panel')
  const controls = page.locator('.studio-controls')
  await expect(preview.locator('.studio-preview-empty')).toBeVisible()
  const positions = await Promise.all([composer, preview, controls].map((item) => item.evaluate((element) => {
    const { x, y, width } = element.getBoundingClientRect()
    return { x, y, width }
  })))
  expect(positions[0].x).toBeLessThan(positions[1].x)
  expect(positions[2].x).toBeLessThan(positions[1].x)
  expect(Math.abs(positions[0].y - positions[1].y)).toBeLessThan(8)
  expect(positions[1].width).toBeGreaterThan(400)

  await page.getByLabel('主体正向词', {exact:true}).fill('portrait, soft evening light')
  await page.getByRole('button', { name: '开始生成候选图' }).click()
  await expect(page.getByRole('button', { name: '放大查看候选图 1' })).toBeVisible()
  await page.getByRole('button', { name: '放大查看候选图 1' }).click()
  const lightbox = page.getByRole('dialog', { name: '放大预览候选图 1' })
  await expect(lightbox.locator('.studio-lightbox-image img')).toBeVisible()
  await expect(lightbox).toContainText('41')
  await lightbox.getByTitle('放大', { exact: true }).click()
  await expect(lightbox.getByTitle('还原缩放')).toHaveText('125%')
  await lightbox.getByTitle('全屏').click()
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true)
  await lightbox.getByTitle('全屏').click()
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false)
  await lightbox.getByRole('button', { name: '下一张' }).click()
  await expect(page.getByRole('dialog', { name: '放大预览候选图 2' })).toBeVisible()
  await page.getByRole('button', { name: '关闭放大预览' }).click()

  await page.getByRole('button', { name: /图片服务已配置/ }).click()
  const configPanel = page.locator('.studio-config-backdrop .panel')
  await expect(configPanel).toBeVisible()
  expect(await configPanel.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(700)
  expect(await page.locator('.svc-label label').first().evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(13)
})
