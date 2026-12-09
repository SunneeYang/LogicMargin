import { expect, test } from '@playwright/test'
import { closeSettings, openSettings } from './ui.ts'

test('entry anchor badge and canvas display toggles preserve flow and drafts', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')

  // Every scene visually highlights its flow starting node with a clear "起点" anchor badge.
  const entryNode = page.locator('.react-flow__node[data-id="upgrade-start"]')
  await expect(entryNode.locator('.review-node')).toHaveClass(/is-entry/)
  await expect(entryNode.locator('.node-entry-badge')).toBeVisible()
  await expect(entryNode.locator('.node-entry-badge')).toContainText('起点')
  await expect(page.locator('.react-flow__node[data-id="upgrade-toggle"] .node-entry-badge')).toHaveCount(0)

  // Node code micro-footer is visible by default on nodes with linked source evidence.
  await expect(entryNode.locator('.node-code-foot')).toBeVisible()

  // Pan away from start, then click "回到流程起点" in the bottom canvas island.
  const canvas = (await page.locator('.canvas').boundingBox())!
  await page.mouse.move(canvas.x + 120, canvas.y + 180)
  await page.mouse.down()
  await page.mouse.move(canvas.x + 120, canvas.y - 260, { steps: 6 })
  await page.mouse.up()
  await page.getByRole('button', { name: '回到流程起点', exact: true }).click()
  await expect(entryNode).toBeInViewport({ ratio: 0.5 })

  // Start a draft, then toggle node code footer & minimap in settings without losing draft.
  await entryNode.getByRole('button', { name: '讨论：发起套餐升级', exact: true }).click()
  await page.locator('[data-composer]').getByRole('button', { name: '添加新批注', exact: true }).click()
  const input = page.getByLabel('问题与预期行为')
  await input.fill('切换显示选项后保留这份草稿。')

  const settings = await openSettings(page)
  const codeToggle = settings.getByLabel(/在节点卡片展示源码位置/)
  await expect(codeToggle).toBeChecked()
  await codeToggle.uncheck()
  const minimapToggle = settings.getByLabel(/显示缩略图导览/)
  await minimapToggle.check()
  await closeSettings(page)

  await expect(entryNode.locator('.node-code-foot')).toHaveCount(0)
  await expect(page.locator('.canvas-minimap')).toBeVisible()
  await expect(input).toHaveValue('切换显示选项后保留这份草稿。')

  // Persists across reload.
  await page.reload()
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')
  await expect(page.locator('.react-flow__node[data-id="upgrade-start"] .node-code-foot')).toHaveCount(0)
  await expect(page.locator('.canvas-minimap')).toBeVisible()
})

for (const width of [320, 390]) {
  test(`entry button and legend stay reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/')
    await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')
    await expect(page.getByRole('button', { name: '回到流程起点', exact: true })).toBeInViewport({ ratio: 1 })
    await page.locator('.canvas-legend > summary').click()
    const legend = page.getByLabel('流程图图例', { exact: true })
    await expect(legend).toBeVisible()
    const bounds = (await legend.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.locator('.canvas-legend > summary').focus()
    await page.keyboard.press('Escape')
    await expect(legend).not.toBeVisible()
  })
}
