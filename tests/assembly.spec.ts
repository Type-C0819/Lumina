import { test, expect, type Page } from '@playwright/test'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const shot = async (page: Page, name: string) => {
  if (process.env.LUMINA_CHECK_LAYOUT) {
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `.work/studio-violet/real-${name}.jpg`, quality: 92 })
  }
}
test('组装器：圆盘、完整面板与工坊共用三栏，切页刷新和另存方案保留原文', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: async () => copied,
        writeText: async (text: string) => {
          copied = text
        },
      },
    })
  })
  const btn = (s: string) => button(page, s),
    orb = btn('提示词组装器'),
    dial = page.locator('.mix-dial'),
    full = page.locator('.mix-editor')
  await page.goto('/')
  await orb.click()
  await expect(dial).toBeVisible()
  await dial.getByTitle('添加主体正向词').click()
  await page
    .getByLabel('标签内容')
    .fill('solo, blue hair, falling petals, sunset, sea, cloud, soft light, side profile')
  await btn('确认').click()
  await expect(dial.locator('.mix-tag')).toHaveCount(8)
  await shot(page, 'dial')
  await dial.getByTitle('完整展开').click()
  await btn('文本模式').click()
  const style = '1.2::paint,  sky::, \nwatercolor,  ',
    negative = ' (noisy, broken:1.3)，  text'
  await page.getByLabel('组装风格正向词').fill(style)
  await page.getByLabel('组装反向词').fill(negative)
  await btn('标签模式').click()
  await shot(page, 'full')
  await btn('文本模式').click()
  await expect(page.getByLabel('组装反向词')).toHaveValue(negative)
  await full.getByTitle('复制风格组合').click()
  await expect
    .poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n')))
    .toBe(style)
  await btn('另存为方案').click()
  await page.getByLabel('方案名称').fill('日落')
  await btn('保存方案').click()
  await expect(full.locator('.mix-plan')).toContainText('日落')
  await full.getByTitle('清空主体组合').click()
  await expect(page.getByLabel('组装主体正向词')).toHaveValue('')
  await full.locator('.mix-plan button').first().click()
  await btn('未命名方案').click()
  await full.getByTitle('收起组装器').click()
  await btn('生图工坊').click()
  await page.getByLabel('主体正向词', { exact: true }).fill('portrait')
  await btn('画风库').click()
  await page.reload()
  await orb.click()
  await expect(full).toBeVisible()
  await btn('文本模式').click()
  await expect(page.getByLabel('组装风格正向词')).toHaveValue(style)
  await full.locator('.mix-go').click()
  await expect(page.getByLabel('主体正向词', { exact: true })).toHaveValue(/^portrait, solo, blue hair/)
  await expect(page.getByLabel('反向词', { exact: true })).toHaveValue(negative)
  await orb.click({ button: 'right' })
  await expect(dial).toBeVisible()
  await page.keyboard.press('Escape')
  await orb.hover()
  await btn('完整展开').click()
  await full.getByTitle('固定侧栏').click()
  await expect(full).toHaveClass(/docked/)
  await shot(page, 'dock')
  await btn('提示词典').click()
  await expect(page.locator('.lex-page .composer')).toBeHidden()
  await expect(page.locator('.dict-row').first()).toBeVisible()
  await shot(page, 'dock-lex')
  await btn('我的词库').click()
  await expect(btn('新增词条')).toBeVisible()
  await full.getByTitle('解除侧栏').click()
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})
test('悬浮位置记忆、拖动标签及权重、快捷键隔离、偏好开关与窄屏展开', async ({ page }) => {
  const btn = (s: string) => button(page, s),
    orb = btn('提示词组装器'),
    full = page.locator('.mix-editor')
  await page.goto('/')
  await orb.hover()
  await page.mouse.down()
  await page.mouse.move(84, 270, { steps: 10 })
  await page.mouse.up()
  await expect(orb).toHaveAttribute('aria-expanded', 'false')
  await page.reload()
  await expect(orb).toBeVisible()
  expect((await orb.boundingBox())!.x).toBeLessThan(18)
  await btn('生图工坊').click()
  await page.getByLabel('主体正向词', { exact: true }).fill('sunset')
  let submits = 0
  await page.locator('.studio-generate').evaluate((el) =>
    el.addEventListener('click', (e) => {
      e.stopPropagation()
      el.setAttribute('data-clicked', 'yes')
    })
  )
  await page.route('**/local/generator/generate', (route) => {
    submits++
    return route.abort()
  })
  await orb.click({ button: 'right' })
  await btn('文本模式').click()
  await page.getByLabel('组装主体正向词').fill('violet, night')
  await page.keyboard.press('Control+Enter')
  expect(submits).toBe(0)
  await expect(page.locator('.studio-generate')).not.toHaveAttribute('data-clicked', 'yes')
  await btn('标签模式').click()
  await full.locator('.mix-tag').first().dragTo(full.locator('.negative_prompt .mix-chips'))
  await expect(full.locator('.negative_prompt')).toContainText('violet')
  await btn('violet').click()
  await btn('权重 +0.1').click()
  await btn('确认').click()
  await expect(full.locator('.negative_prompt')).toContainText('(violet:1.1)')
  await full.getByTitle('快速展开').click()
  await page.setViewportSize({ width: 320, height: 640 })
  await expect(page.locator('.mix-dial')).toBeInViewport({ ratio: 0.99 })
  await shot(page, 'mobile-dial')
  await page.locator('.dial-grow').click()
  await expect(full).toBeInViewport({ ratio: 0.99 })
  await shot(page, 'mobile-full')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.setViewportSize({ width: 1380, height: 880 })
  await page.keyboard.press('Escape')
  await btn('设置').click()
  await page.getByRole('switch', { name: /显示悬浮球/ }).click()
  await btn('关闭').click()
  await expect(orb).not.toBeAttached()
})
test('快速圆盘可直接选公共词条并继续在完整面板中调整', async ({ page }) => {
  await page.goto('/')
  await button(page, '提示词组装器').click()
  await page.locator('.segment0').click()
  await button(page, '词库').click()
  const picker = page.locator('.dict-picker')
  await picker.locator('.pick-term').first().click()
  await button(page, '我的词库').click()
  await expect(picker.locator('.combo-chips>div')).toHaveCount(1)
  await button(page, '完成组装').click()
  await expect(picker).not.toBeAttached()
  await expect(page.locator('.dial-body.style_prompt .mix-tag')).toHaveCount(1)
  await page.locator('.dial-grow').click()
  await expect(page.locator('.mix-editor .style_prompt .mix-tag')).toHaveCount(1)
})

test('作品详情中选词、翻图收集与嵌套编辑使用同一个悬浮组装器', async ({ page }) => {
  await page.route('**/local/snapshot', async (route) => {
    const snapshot = await (await route.fetch()).json()
    const works = snapshot.works.slice(0, 2).map((work: object) => ({
      ...work,
      style_prompt: 'watercolor',
      positive_prompt: 'violet, sunset, blue sky',
      negative_prompt: 'noise',
    }))
    await route.fulfill({ json: { ...snapshot, works } })
  })
  await page.goto('/')
  await page.locator('.tile .picture').first().click()
  const view = page.getByRole('dialog', { name: '作品详情' })
  const orb = view.getByRole('button', { name: '提示词组装器', exact: true })
  const full = view.locator('.mix-editor')
  await expect(orb).toBeVisible()
  await view.locator('.p1 p').evaluate((el) => {
    const text = el.firstChild!
    window.getSelection()!.setBaseAndExtent(text, 8, text, 14)
  })
  await view.locator('.p1 .collect-prompt').click()
  await orb.click()
  await expect(view.locator('.dial-body .mix-tag')).toHaveCount(1)
  await expect(view.locator('.dial-body')).toContainText('sunset')
  await view.locator('.p2 .collect-prompt').click()
  await expect(view.locator('.dial-body')).toContainText('noise')
  await view.locator('.dial-grow').click()
  await full.getByRole('button', { name: 'noise', exact: true }).click()
  await expect(page.getByLabel('标签内容')).toHaveValue('noise')
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('标签内容')).not.toBeAttached()
  await expect(full).toBeVisible()
  await full.getByRole('button', { name: '文本模式' }).click()
  const title = view.locator('.work-title h2')
  const first = await title.textContent()
  await view.getByLabel('组装主体正向词').press('ArrowRight')
  await expect(title).toHaveText(first!)
  await shot(page, 'detail-mix')
  await page.keyboard.press('Escape')
  await expect(full).not.toBeAttached()
  await view.getByRole('button', { name: '下一幅' }).click()
  await expect(title).not.toHaveText(first!)
  await view.getByRole('button', { name: '全部提示词加入组装器' }).click()
  await orb.click()
  await expect(view.getByLabel('组装主体正向词')).toHaveValue('sunset, violet, sunset, blue sky')
  await full.getByTitle('固定侧栏').click()
  await expect(full).toHaveClass(/docked/)
  await shot(page, 'detail-dock')
  expect((await view.locator('.panel').boundingBox())!.width).toBeLessThanOrEqual(
    (await full.boundingBox())!.x + 1
  )
  await full.getByTitle('解除侧栏').click()
  await full.locator('.mix-go').click()
  await expect(view).not.toBeAttached()
  await expect(page.getByLabel('风格正向词', { exact: true })).toHaveValue('watercolor')
  await expect(page.getByLabel('反向词', { exact: true })).toHaveValue('noise, noise')
  await expect(page.locator('.mix-orb')).toHaveCount(1)
})
