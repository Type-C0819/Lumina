import { test, expect } from '@playwright/test'

test('示例展厅、画风卡片和详情预览', async ({ page }) => {
  test.skip(!process.env.LUMINA_PREVIEW, '在新的临时画廊中单独生成使用说明的预览图')
  await page.setViewportSize({ width: 1500, height: 1020 })
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const shot = async (file: string) => {
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(
        [...document.images]
          .filter((img) => img.getBoundingClientRect().top < innerHeight)
          .map((img) => img.decode())
      )
    })
    await page.mouse.move(10, 10)
    await page.waitForTimeout(1150)
    await page.screenshot({ path: 'preview/' + file + '.jpg', quality: 95 })
  }
  await expect(page.locator('.heading .count')).toHaveText('24')
  await expect(page.getByRole('heading', { name: '紫藤花语', exact: true })).toBeVisible()
  await shot('gallery')
  await button('查看作品').click()
  await shot('detail')
  await page.keyboard.press('Escape')
  await button('画风库').click()
  await shot('styles')
  await button('作品画廊').click()
  await button('多选').click()
  await button('选择 星辰的馈赠').click()
  await button('选择 樱吹雪').click()
  await button('对比').click()
  await shot('compare')
})
