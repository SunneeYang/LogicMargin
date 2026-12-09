import { expect, test } from '@playwright/test'

for (const device of [
  { width: 320, height: 844, mode: 'dark' },
  { width: 390, height: 844, mode: 'light' },
  { width: 684, height: 584, mode: 'dark' },
]) {
  test.describe(`display settings at ${device.width}px`, () => {
    test.use({ viewport: { width: device.width, height: device.height }, isMobile: true, hasTouch: true, locale: 'zh-CN' })

    for (const locale of ['zh-CN', 'en']) test(`${locale} keeps language, floating island, and legend reachable`, async ({ page }, info) => {
      await page.addInitScript(({ mode }) => {
        localStorage.setItem('logic-margin:appearance', JSON.stringify({ theme: 'paper', mode }))
        localStorage.setItem('logic-margin:language', 'zh-CN')
      }, { mode: locale === 'zh-CN' ? 'dark' : device.mode })
      await page.goto('/')
      await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')

      const appearance = page.locator('.settings-trigger')
      await appearance.tap()
      const language = page.locator('#interface-language')
      await language.scrollIntoViewIfNeeded()
      await expect(language).toBeInViewport({ ratio: 1 })
      await language.locator(`button[value="${locale}"]`).tap()
      await expect(language.locator(`button[value="${locale}"]`)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      await page.keyboard.press('Escape')

      // Floating bottom island stays within viewport width on all phone sizes.
      const island = page.locator('.canvas-island')
      await expect(island).toBeInViewport({ ratio: 1 })
      const islandBox = (await island.boundingBox())!
      expect(islandBox.x).toBeGreaterThanOrEqual(0)
      expect(islandBox.x + islandBox.width).toBeLessThanOrEqual(device.width + 1)

      const legendToggle = page.locator('.canvas-legend > summary')
      await legendToggle.tap()
      const legend = page.locator('.canvas-legend-panel')
      await expect(legend).toBeVisible()
      const legendBox = (await legend.boundingBox())!
      expect(legendBox.x).toBeGreaterThanOrEqual(0)
      expect(legendBox.x + legendBox.width).toBeLessThanOrEqual(device.width + 1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(device.width)
      if (device.width === 320 && locale === 'en') await page.screenshot({ path: info.outputPath('display-settings-legend-expanded.png') })

      await legendToggle.focus()
      await page.keyboard.press('Escape')
      await expect(legend).not.toBeVisible()
    })
  })
}
