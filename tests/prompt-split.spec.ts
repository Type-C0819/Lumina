import { test, expect } from '@playwright/test'
import { crc32, deflateSync } from 'node:zlib'

// Actual PNG uploads, including portrait files with focus but no text chunks.
function picture(name: string, prompt?: string) {
  function chunk(kind: string, body: Buffer) {
    const size = Buffer.alloc(4),
      checksum = Buffer.alloc(4)
    size.writeUInt32BE(body.length)
    const data = Buffer.concat([Buffer.from(kind), body])
    checksum.writeUInt32BE(crc32(data))
    return Buffer.concat([size, data, checksum])
  }
  const ihdr = Buffer.from([0, 0, 0, 40, 0, 0, 0, 64, 8, 2, 0, 0, 0])
  const pixels = Buffer.alloc(121 * 64)
  for (let j = 0; j < 64; j++)
    for (let i = 0; i < 40; i++) {
      const k = 121 * j + 1 + i * 3
      pixels[k] = i * 5
      pixels[k + 1] = j * 3
      pixels[k + 2] = 160
    }
  const tags =
    prompt === undefined
      ? []
      : [
          chunk(
            'tEXt',
            Buffer.from(
              'Comment\0' + JSON.stringify({ prompt, uc: 'keep, original', seed: 0 }),
              'latin1'
            )
          ),
        ]
  const buffer = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    ...tags,
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return { name: name + '.png', mimeType: 'image/png', buffer }
}

test('拖入含权重的分段原图，可预览、撤销、调整、保存及重新识别', async ({ page }) => {
  const style = '<artist>2::artist:sample::</artist>, <style>1.25::ink, paper::, watercolor</style>'
  const subject = 'hero_(story),1girl,\n -1.2::dawn, a,b::,  sky,'
  const raw = style + '\n' + subject
  const img = picture('分栏回放', raw)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await page.goto('/')
  await expect(page.locator('.heading .count')).toBeVisible()
  const dataTransfer = await page.evaluateHandle(
    ({ name, bytes }) => {
      const dt = new DataTransfer()
      dt.items.add(new File([Uint8Array.from(bytes)], name, { type: 'image/png' }))
      return dt
    },
    { name: img.name, bytes: [...img.buffer] }
  )
  await page.dispatchEvent('body', 'drop', { dataTransfer })
  await expect(field('风格提示词')).toHaveValue(style)
  await expect(field('正面提示词')).toHaveValue(subject)
  await expect(field('负面提示词')).toHaveValue('keep, original')
  await page.screenshot({ path: '.work/split-editor.png' })
  await button('撤销分割').click()
  await expect(field('正面提示词')).toHaveValue(raw)
  await expect(field('风格提示词')).toHaveValue('')
  await button('预览分割').click()
  await expect(page.locator('.split-source')).toHaveText(raw)
  await button('分界线后移').click()
  await button('交换前后').click()
  await button('确认分割').click()
  await expect(field('正面提示词')).toHaveValue(style + '\nhero_(story)')
  await expect(field('负面提示词')).toHaveValue('keep, original')
  await button('调整分割').click()
  await button('交换前后').click()
  await button('分界线前移').click()
  await page.screenshot({ path: '.work/split-dialog.png' })
  await button('确认分割').click()
  await button('保存作品').click()
  await button('查看 分栏回放').click()
  await button('编辑').click()
  await expect(field('风格提示词')).toHaveValue(style)
  await expect(field('正面提示词')).toHaveValue(subject)
  await field('负面提示词').fill('manual negative')
  await field('正面提示词').fill('manual subject')
  await button('重新识别').click()
  await expect(page.locator('.split-dialog[open]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.split-dialog')).toHaveCount(0)
  await expect(field('正面提示词')).toHaveValue('manual subject')
  await button('重新识别').click()
  await button('确认分割').click()
  await expect(field('负面提示词')).toHaveValue('manual negative')
  await expect(field('正面提示词')).toHaveValue(subject)
  await button('撤销分割').click()
  await expect(field('正面提示词')).toHaveValue('manual subject')
})

test('同批共用片段仅建议，竖图无元数据不误报，逐张独立确认', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 824 })
  await page.goto('/')
  await page.getByRole('button', { name: '添加作品', exact: true }).first().click()
  const rows = ['a pale moon', 'a paper boat', 'a little bird'].map((p, i) =>
    picture(String(i), 'painterly, cloud motif, ' + p)
  )
  await page.locator('.editor input[type=file]').setInputFiles([...rows, picture('no-meta')])
  await expect(page.locator('.split-status')).toContainText('共同画风片段')
  await expect(page.locator('#style_prompt')).toHaveValue('')
  await page.getByText('预览分割').click()
  await page.screenshot({ path: '.work/split-mobile.png' })
  await page.getByText('确认分割').click()
  await expect(page.locator('#style_prompt')).toHaveValue('painterly, cloud motif')
  await expect(page.locator('#positive_prompt')).toHaveValue('a pale moon')
  await page.locator('.film img[alt="1.png"]').click()
  await expect(page.locator('#style_prompt')).toHaveValue('')
  await page.locator('.film img[alt="no-meta.png"]').click()
  await expect(page.locator('.file-side p')).toContainText('未检测到生成元数据')
})

test('识别返回时不覆盖手工输入或清空操作', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '添加作品', exact: true }).first().click()
  let resume!: () => void
  const wait = new Promise<void>((r) => (resume = r))
  await page.route('**/local/prompt-splits', async (route) => {
    await wait
    await route.continue()
  })
  await page
    .locator('.editor input[type=file]')
    .setInputFiles(picture('race', '<style>impressionism</style>, solo, cat'))
  await page.locator('#style_prompt').fill('manual')
  await page.locator('#positive_prompt').fill('erase')
  await page.locator('#positive_prompt').fill('')
  resume()
  await expect(page.locator('#negative_prompt')).toHaveValue('keep, original')
  await expect(page.locator('#style_prompt')).toHaveValue('manual')
  await expect(page.locator('#positive_prompt')).toHaveValue('')
})

test('已有画风在末尾，反向词变化不影响分割，原始权重和换行不被改写', async ({ page, request }) => {
  const headers = { 'X-Lumina': 'gallery' }
  const preset = await request.post('/local/styles', {
    headers,
    data: {
      name: '水纹样本',
      prompt: '1.25::ink wash, light::, blue glow',
      negative_prompt: 'preset negative',
    },
  })
  expect(preset.ok()).toBeTruthy()
  const { id } = await preset.json()
  try {
    const style = '1.25::Ink_Wash, light::,\nblue glow'
    const subject = 'a pond,  blue glow,\n2::clouds, stars::'
    await page.goto('/')
    await page.getByRole('button', { name: '添加作品', exact: true }).first().click()
    await page
      .locator('.editor input[type=file]')
      .setInputFiles(picture('suffix', subject + ', ' + style))
    await expect(page.locator('#style_prompt')).toHaveValue(style)
    await expect(page.locator('#style-name')).toHaveValue('水纹样本')
    await expect(page.locator('#positive_prompt')).toHaveValue(subject)
    await expect(page.locator('#negative_prompt')).toHaveValue('keep, original')
    await page.getByText('调整分割').click()
    await page.getByText('恢复原文').click()
    await expect(page.locator('#positive_prompt')).toHaveValue(subject + ', ' + style)
    await expect(page.locator('#style-name')).toHaveValue('')
    await expect(page.locator('#negative_prompt')).toHaveValue('keep, original')
  } finally {
    await request.delete(`/local/styles/${id}`, { headers })
  }
})

test('上传时高置信度变体自动回填库名，保持独立和仅推荐时不套用', async ({ page, request }) => {
  const headers = { 'X-Lumina': 'gallery' }
  const prompt = '1.2::artist:willow_spring::, watercolor, soft edges'
  const variant = prompt.replace('1.2', '1.4')
  const preset = await request.post('/local/styles', {
    headers,
    data: { name: '春水微澜', prompt, negative_prompt: 'keep, original' },
  })
  expect(preset.ok()).toBeTruthy()
  const { id } = await preset.json()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const name = page.locator('#style-name')
  const banner = page.locator('.editor .binding-line')
  await page.goto('/')
  await button('添加作品').first().click()
  await page
    .locator('.editor input[type=file]')
    .setInputFiles([
      picture('春池', `Style: ${variant}\nSubject: white birds`),
      picture('春树', `Style: ${variant}\nSubject: willow tree`),
    ])
  await expect(banner).toContainText('入库时关联 · 春水微澜')
  await expect(name).toHaveValue('春水微澜')
  await expect(page.locator('#style_prompt')).toHaveValue(variant)
  await expect(page.locator('#positive_prompt')).toHaveValue('white birds')
  await expect(button('撤销分割')).toBeVisible()
  await banner.click()
  await button('保持独立').click()
  await expect(name).toHaveValue('')
  await button('恢复匹配').click()
  await expect(name).toHaveValue('春水微澜')
  await page.locator('#style_prompt').fill(variant + ', twilight')
  await expect(banner).toContainText('推荐画风 · 春水微澜')
  await expect(name).toHaveValue('')
  await page.locator('#style_prompt').fill(variant)
  await expect(name).toHaveValue('春水微澜')
  await button('保存 2 幅').click()
  await expect(page.locator('.editor')).not.toBeAttached()
  const { works } = await (await request.get('/local/snapshot', { headers })).json()
  for (const title of ['春池', '春树']) {
    expect(works.find((w: { title: string }) => w.title === title)).toMatchObject({
      style_id: id,
      style_name: '春水微澜',
      style_prompt: variant,
      negative_prompt: 'keep, original',
    })
  }
})

test('临时名可被匹配替换，迟到的匹配不覆盖手填名，立即保存仍按当前配方命名', async ({
  page,
  request,
}) => {
  const headers = { 'X-Lumina': 'gallery' }
  const prompt = 'artist:oak_leaf, gouache, rich foliage'
  const preset = await request.post('/local/styles', {
    headers,
    data: { name: '橡林重彩', prompt, negative_prompt: 'noise' },
  })
  expect(preset.ok()).toBeTruthy()
  const { id } = await preset.json()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const name = page.locator('#style-name')
  const style = page.locator('#style_prompt')
  const negative = page.locator('#negative_prompt')
  await page.goto('/')
  await button('添加作品').first().click()
  await page
    .locator('.editor input[type=file]')
    .setInputFiles([picture('晨林', 'a path through trees'), picture('晚林', 'a hill at sunset')])
  await expect(button('保存 2 幅')).toBeEnabled()
  let resume!: () => void
  const pending = new Promise<void>((r) => (resume = r))
  await page.route(
    '**/local/styles/match',
    async (route) => {
      await pending
      await route.continue()
    },
    { times: 1 }
  )
  await style.fill(prompt)
  await style.blur()
  await expect(name).toHaveValue('Artist · oak leaf')
  resume()
  await expect(name).toHaveValue('橡林重彩')
  await negative.fill('late response')
  // Even if a handwritten name happens to be identical to the generated label, keep it.
  await name.fill('Artist · oak leaf')
  await expect(page.locator('.editor .binding-line')).toContainText('入库时关联 · 橡林重彩')
  await expect(name).toHaveValue('Artist · oak leaf')
  await page.getByAltText('晚林.png').click()
  await expect(name).toHaveValue('')
  await page.route('**/local/styles/match', (route) => route.abort())
  await style.fill(prompt)
  await style.blur()
  await expect(name).toHaveValue('Artist · oak leaf')
  await button('保存 2 幅').click()
  await expect(page.locator('.editor')).not.toBeAttached()
  const { works } = await (await request.get('/local/snapshot', { headers })).json()
  const saved = (title: string) => works.find((w: { title: string }) => w.title === title)
  expect(saved('晨林')).toMatchObject({
    style_id: id,
    style_name: 'Artist · oak leaf',
    negative_prompt: 'late response',
  })
  expect(saved('晚林')).toMatchObject({ style_id: id, style_name: '橡林重彩' })
})

test('原图识别返回得较晚，手填名称仍保留，分割和撤销不改名', async ({ page, request }) => {
  const headers = { 'X-Lumina': 'gallery' }
  const prompt = 'artist:reed_bay, ink wash, brushwork'
  const preset = await request.post('/local/styles', {
    headers,
    data: { name: '芦汀', prompt, negative_prompt: 'noise' },
  })
  expect(preset.ok()).toBeTruthy()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const name = page.locator('#style-name')
  await page.goto('/')
  await button('添加作品').first().click()
  let resume!: () => void
  const pending = new Promise<void>((r) => (resume = r))
  await page.route('**/local/prompt-splits', async (route) => {
    await pending
    await route.continue()
  })
  await page.locator('.editor input[type=file]').setInputFiles(picture('芦苇', `${prompt}, solo, dawn`))
  await name.fill('我给这幅图起的名字')
  resume()
  await expect(page.locator('#style_prompt')).toHaveValue(prompt)
  await expect(page.locator('#positive_prompt')).toHaveValue('solo, dawn')
  await expect(name).toHaveValue('我给这幅图起的名字')
  await button('撤销分割').click()
  await expect(name).toHaveValue('我给这幅图起的名字')
  await button('预览分割').click()
  await button('确认分割').click()
  await expect(name).toHaveValue('我给这幅图起的名字')
})
