import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

test('角色收纳：批量设置、独立标题和提示词、比较、改名、恢复与机器人补全', async ({ page }) => {
  test.setTimeout(125000)
  page.setDefaultTimeout(7500)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const files = page.locator('.editor input[type=file]')
  const search = field('搜索作品、角色、标签或提示词')
  const count = page.locator('.heading .count')
  const album = page.locator('dialog.album')
  const title = '月见'
  const character = '望月千夏'
  const cover = (n: number) => button(`打开角色作品 ${character}，${n} 幅`)
  const esc = () => page.keyboard.press('Escape')
  const shot = async (name: string) => {
    if (!process.env.LUMINA_PREVIEW) return
    await page.mouse.move(12, 12)
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(
        [...document.querySelectorAll<HTMLImageElement>('.variant-frame img,.cover-mosaic img')].map(
          (img) => img.decode()
        )
      )
    })
    await page.waitForTimeout(850)
    await page.screenshot({ path: `preview/${name}.jpg`, quality: 94 })
  }
  await page.goto('/')
  await expect(count).toBeVisible()
  await page.getByRole('banner').getByRole('button', { name: '添加作品' }).click()
  await files.setInputFiles(['samples/demo-1554.webp', 'samples/demo-1562.webp'])
  await field('作品标题').fill('  月见 ')
  await field('画风名称').fill('春樱薄彩')
  await field('风格提示词').fill('sakura, soft pastels, gold leaf')
  await field('正面提示词').fill('spring flowers')
  await field('负面提示词').fill('no shadows')
  await button('设为首页精选').click()
  await field('横幅位置').fill('20')
  await page.locator('.film img').nth(1).click()
  await field('作品标题').fill(title)
  await expect(page.locator('.character-hint')).toHaveCount(0)
  await field('作品标题').fill('霜月')
  await field('画风名称').fill('枫色和绘')
  await field('风格提示词').fill('autumn maple, vermilion, rim light')
  await field('正面提示词').fill('paper umbrella')
  await field('负面提示词').fill('no rain')
  await page.locator('.film img').first().click()
  await button('统一标题').click()
  await button('统一为当前标题').click()
  await field('角色名').fill(character)
  await button('统一角色').click()
  await button('统一为当前角色').click()
  await expect(page.locator('.character-hint')).toContainText('2 幅')
  await button('保存 2 幅').click()
  await expect(cover(2)).toBeVisible()
  await page.reload()
  await expect(cover(2)).toBeVisible()
  await search.fill(character)
  await expect(count).toHaveText('2')
  await expect(page.locator('.tile')).toHaveCount(1)
  await button('角色收纳').click()
  await expect(page.locator('.tile')).toHaveCount(2)
  await page.reload()
  await expect(button('角色收纳')).toHaveAttribute('aria-pressed', 'false')
  await button('角色收纳').click()
  await expect(cover(2)).toBeVisible()
  await shot('character-gallery')
  await button('同角色作品 · 2 幅').click()
  await expect(album.locator('.variant')).toHaveCount(2)
  await shot('character')
  await button('画风对比').click()
  await shot('character-compare')
  await expect(page.locator('.compare-names')).toContainText('春樱薄彩')
  await expect(page.locator('.compare-names')).toContainText('枫色和绘')
  for (const text of ['spring flowers', 'no shadows', 'paper umbrella', 'no rain']) {
    await expect(page.locator('.compare-scroll')).toContainText(text)
  }
  await button('滑动').click()
  await field('对比位置').fill('74')
  await esc()
  await expect(album).toBeVisible()
  await button('查看 月见 · 春樱薄彩').click()
  await expect(page.locator('.viewer .p0')).toContainText('sakura')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.viewer .p0')).toContainText('autumn maple')
  await button('编辑').click()
  await field('作品标题').fill('月见·秋')
  await button('保存修改').click()
  await expect(page.locator('.work-title h2')).toHaveText('月见·秋')
  await esc()
  await expect(album.locator('.variant')).toHaveCount(2)
  await button('查看 月见·秋 · 枫色和绘').click()
  await button('编辑').click()
  await field('角色名').fill('')
  await button('保存修改').click()
  await expect(page.locator('.editor')).toHaveCount(0)
  await expect(page.locator('.viewer .work-character')).toHaveCount(0)
  await esc()
  await expect(page.locator('.viewer')).toHaveCount(0)
  await expect(album.locator('.variant')).toHaveCount(1)
  await esc()
  await expect(album).toHaveCount(0)
  await expect(cover(2)).toHaveCount(0)
  await button('查看 月见·秋').click()
  await expect(button('添加同角色作品')).toHaveCount(0)
  await button('编辑').click()
  await field('角色名').fill('千夏')
  await expect(page.locator('.character-hint')).toContainText(`将补全为「${character}」`)
  await shot('character-editor')
  await expect(page.locator('.character-hint')).toContainText('2 幅')
  await button('保存修改').click()
  await page.locator('.viewer').getByRole('button', { name: '同角色作品 · 2 幅' }).click()
  await button('查看 月见 · 春樱薄彩').click()
  await button('移入回收站').click()
  await expect(page.locator('.confirm')).toContainText('春樱薄彩')
  await button('仅移除此幅').click()
  await expect(album.locator('.variant')).toHaveCount(1)
  await esc()
  await page.reload()
  await expect(button('查看 月见·秋')).toBeVisible()
  await shot('character-recover')
  await button('查看回收站').click()
  await expect(page.locator('.trashed').first()).toContainText('还原后加入角色组')
  await page.locator('.trashed').first().getByRole('button', { name: '还原作品' }).click()
  await expect(page.locator('.trash-join')).toHaveCount(0)
  await button('关闭').click()
  await cover(2).click()
  await button('添加同角色作品').click()
  await expect(field('作品标题')).toHaveValue('')
  await expect(field('角色名')).toHaveValue(character)
  await files.setInputFiles('samples/demo-1196.webp')
  await field('作品标题').fill('星夜')
  await field('画风名称').fill('星野剪影')
  await field('风格提示词').fill('paper cut, stars, ink')
  await button('保存作品').click()
  await expect(album.locator('.variant')).toHaveCount(3)
  await button('画风对比').click()
  await button('选择 月见·秋 · 枫色和绘').click()
  await button('选择 星夜 · 星野剪影').click()
  await button('开始对比 2/2').click()
  await expect(page.locator('.compare-names span')).toHaveText(['月见·秋 · 枫色和绘', '星夜 · 星野剪影'])
  await esc()
  await album.locator('.variant').nth(0).locator('.like').click()
  await expect(album.locator('.liked')).toHaveCount(1)
  await album.locator('.variant').nth(1).locator('.like').click()
  await expect(album.locator('.liked')).toHaveCount(2)
  await esc()
  await button('我的收藏').click()
  await cover(2).click()
  await expect(album.locator('.variant')).toHaveCount(2)
  await button('查看全部 3 幅').click()
  await expect(album.locator('.variant')).toHaveCount(3)
  await esc()
  await button('作品画廊').click()
  await search.fill('sakura')
  await expect(count).toHaveText('1')
  await button('查看 月见').click()
  await button('同角色作品 · 3 幅').click()
  await expect(album.locator('.variant')).toHaveCount(3)
  await esc()
  await search.fill(character)
  await button('多选').click()
  await expect(page.locator('.tile')).toHaveCount(3)
  await page.locator('.tile .pick').first().click()
  await expect(page.locator('.bulk')).toContainText('已选 1')
  await button('退出多选').click()
  await cover(3).click()
  const headers = { 'X-Lumina': 'gallery' }
  const { token } = await (await page.request.post('/local/bot/rotate', { headers })).json()
  const upload = await page.request.post('/api/v1/works', {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: { name: 'qq.webp', mimeType: 'image/webp', buffer: readFileSync('samples/demo-1284.webp') },
      title: '冬日',
      character_name: '千夏',
      style_name: '糖霜水彩',
      style_prompt: 'transparent watercolor',
    },
  })
  expect(upload.status()).toBe(201)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(album.locator('.variant')).toHaveCount(4)
  await expect(button('查看 冬日 · 糖霜水彩')).toBeVisible()
  await page.request.post('/local/bot/disable', { headers })
  await esc()
  for (const width of [320, 390, 660, 724, 840, 1160]) {
    await page.setViewportSize({ width, height: 820 })
    await expect(cover(4)).toBeVisible()
    expect(
      await page.evaluate(() => document.body.scrollWidth - innerWidth),
      `${width}px gallery`
    ).toBeLessThanOrEqual(1)
    await cover(4).click()
    await expect(album.locator('.variant')).toHaveCount(4)
    expect(
      await album.locator('.panel').evaluate((p) => p.scrollWidth - p.clientWidth),
      `${width}px album`
    ).toBeLessThanOrEqual(1)
    await esc()
  }
  expect(errors).toEqual([])
})

test('从单幅详情补入同角色不同文件，旧图和两份下载均保留', async ({ page }) => {
  page.setDefaultTimeout(9000)
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const upload = (sample: number) =>
    page.locator('.editor input[type=file]').setInputFiles({
      name: '远空.webp',
      mimeType: 'image/webp',
      buffer: readFileSync(`samples/demo-${sample}.webp`),
    })
  await page.goto('/')
  await expect(page.locator('.heading .count')).toBeVisible()
  await page.getByRole('banner').getByRole('button', { name: '添加作品' }).click()
  await upload(1053)
  await field('角色名').fill('雪山遥')
  await field('画风名称').fill('夏日云海')
  await field('正面提示词').fill('summer, white dress')
  await btn('保存作品').click()
  await btn('查看 远空').click()
  await btn('添加同角色作品').click()
  await expect(field('作品标题')).toHaveValue('')
  await expect(field('角色名')).toHaveValue('雪山遥')
  await upload(854)
  await expect(field('正面提示词')).toHaveValue('')
  await field('风格提示词').fill('moonrise, night air')
  await expect(page.locator('.character-hint')).toContainText('2 幅')
  await btn('保存作品').click()
  await expect(page.locator('.variant')).toHaveCount(2)
  const names = []
  for (const [name, id] of [
    ['夏日云海', 1053],
    ['moonrise · night air', 854],
  ] as const) {
    await btn(`查看 远空 · ${name}`).click()
    const download = page.waitForEvent('download')
    await page.getByLabel('下载原图').click()
    const file = await download
    names.push(file.suggestedFilename())
    expect(readFileSync(await file.path()).equals(readFileSync(`samples/demo-${id}.webp`))).toBe(true)
    await page.keyboard.press('Escape')
  }
  expect(names[0]).not.toBe(names[1])
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(btn('打开角色作品 雪山遥，2 幅')).toBeVisible()
  await btn('方格视图').click()
  await expect(page.locator('.character-tile').first()).toHaveCSS('aspect-ratio', '1 / 1')
  await page.setViewportSize({ width: 390, height: 844 })
  await btn('打开角色作品 雪山遥，2 幅').click()
  await expect(page.locator('.variant')).toHaveCount(2)
  await expect(page.locator('.album .panel')).toHaveCSS('align-self', 'center')
  if (process.env.LUMINA_PREVIEW) {
    await page.waitForTimeout(800)
    await page.screenshot({ path: '.work/album-mobile.png' })
  }
})

test('旧图同标题独立展示，原标题可手动填入，歧义候选可选择或保留输入', async ({ page }) => {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const esc = () => page.keyboard.press('Escape')
  for (const [id, character] of [
    [1094, ''],
    [1139, ''],
    [1145, '春野明日香'],
    [1155, '冬野明日香'],
  ] as const) {
    const response = await page.request.post('/local/works', {
      headers: { 'X-Lumina': 'gallery' },
      multipart: {
        file: {
          name: `${id}.webp`,
          mimeType: 'image/webp',
          buffer: readFileSync(`samples/demo-${id}.webp`),
        },
        title: '旧图同题',
        ...(character && { character_name: character, character_auto: 'false' }),
      },
    })
    expect(response.status()).toBe(201)
  }
  await page.goto('/')
  await field('搜索作品、角色、标签或提示词').fill('旧图同题')
  await expect(btn('查看 旧图同题')).toHaveCount(4)
  await expect(btn('角色收纳')).toHaveCount(0)
  await btn('查看 旧图同题').last().click()
  await btn('编辑').click()
  await expect(field('角色名')).toHaveValue('')
  await field('作品标题').fill('新标题')
  await btn('填入原标题').click()
  await expect(field('角色名')).toHaveValue('旧图同题')
  await field('角色名').fill('明日香')
  await expect(btn('春野明日香')).toBeVisible()
  await expect(btn('冬野明日香')).toBeVisible()
  await btn('春野明日香').click()
  await btn('保存修改').click()
  await expect(page.locator('.work-character')).toContainText('春野明日香')
  await esc()
  await btn('清空搜索').click()
  await expect(btn('打开角色作品 春野明日香，2 幅')).toBeVisible()
  await btn('查看 旧图同题').last().click()
  await btn('编辑').click()
  await field('角色名').fill('春野')
  await btn('保留原输入').click()
  await btn('保存修改').click()
  await expect(page.locator('.work-character')).toHaveText('角色名 · 春野')
  await esc()
  await expect(btn('打开角色作品 春野明日香，2 幅')).toBeVisible()
})
