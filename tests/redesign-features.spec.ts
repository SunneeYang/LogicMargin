import { expect, test } from '@playwright/test'
import { sampleReview } from '../src/sample.ts'
import type { ReviewSession } from '../src/session-types.ts'
import { closeSettings, openInspector, openSettings, openTasks } from './ui.ts'

test('every scene highlights its starting node with 起点 and supports one-click and shortcut navigation', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')

  const firstEntry = page.locator('.react-flow__node[data-id="upgrade-start"]')
  const midNode = page.locator('.react-flow__node[data-id="upgrade-level"]')
  await expect(firstEntry.locator('.review-node')).toHaveClass(/is-entry/)
  await expect(firstEntry.locator('.node-entry-badge')).toHaveText('起点')
  await expect(page.locator('.react-flow__node .node-entry-badge')).toHaveCount(1)

  // Select a downstream node and pan away, then click the bottom control bar 起点 button.
  await midNode.locator('.node-title').click()
  await expect(midNode).toHaveClass(/selected/)
  await expect(page.locator('[data-composer][data-state="open"] .discussion-target')).toHaveText('目标套餐可以升级吗？')
  const canvas = (await page.locator('.canvas').boundingBox())!
  await page.mouse.move(canvas.x + 120, canvas.y + 180)
  await page.mouse.down()
  await page.mouse.move(canvas.x + 120, canvas.y - 360, { steps: 6 })
  await page.mouse.up()

  await page.locator('.canvas-island').getByRole('button', { name: '回到流程起点', exact: true }).click()
  await expect(firstEntry).toBeInViewport({ ratio: 0.5 })
  await expect(firstEntry).toHaveClass(/selected/)
  await expect(midNode).not.toHaveClass(/selected/)
  await expect(firstEntry).toBeFocused()
  await expect(page.locator('[data-composer][data-state="open"] .discussion-target')).toHaveText('发起套餐升级')

  // Focus related flow around a deeper node where the entry node is hidden, then use shortcut '0' to return to entry.
  const deepNode = page.locator('.react-flow__node[data-id="upgrade-complete"]')
  await deepNode.locator('.node-title').click()
  await page.locator('.canvas-selection-actions').getByRole('button', { name: '聚焦关联流程', exact: true }).click()
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')
  await expect(firstEntry).toHaveCount(0)
  await page.keyboard.press('0')
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')
  await expect(firstEntry).toBeInViewport({ ratio: 0.5 })
  await expect(firstEntry).toHaveClass(/selected/)
  await expect(firstEntry).toBeFocused()

  // Switching to scene 2 highlights scene 2's own starting node.
  await page.locator('.scene-button').nth(1).click()
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')
  await expect(page.locator('.react-flow__node .node-entry-badge')).toHaveCount(1)
  await expect(page.locator('.react-flow__node .node-entry-badge').first()).toBeVisible()
})

test('command palette searches nodes, scenes, code paths and jumps directly to target drawer', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')

  await page.locator('.cmd-trigger').click()
  const palette = page.locator('.command-palette-dialog')
  await expect(palette).toBeVisible()

  // Entry node is badged with 起点 inside search results.
  const search = palette.getByRole('textbox')
  await search.fill('发起套餐升级')
  const firstItem = palette.locator('.command-palette-item').first()
  await expect(firstItem).toContainText('发起套餐升级')
  await expect(firstItem).toContainText('起点')

  await firstItem.click()
  await expect(palette).not.toBeVisible()
  const drawer = page.locator('[data-composer][data-state="open"]')
  await expect(drawer).toHaveClass(/is-docked/)
  await expect(drawer.locator('.discussion-target')).toHaveText('发起套餐升级')
  await expect(drawer.locator('.drawer-back-btn')).toBeVisible()

  // Breadcrumb navigates smoothly back to the full comment list.
  await drawer.locator('.drawer-back-btn').click()
  await expect(page.locator('.inspector-tabs')).toBeVisible()
})

test('unsubmitted comments and reviewer replies can be withdrawn via two-click confirmation and lock after submission', async ({ page, request }) => {
  const review = structuredClone(sampleReview)
  review.comments = []
  const createdResp = await request.post('/api/review-sessions', { data: { review } })
  expect(createdResp.ok()).toBeTruthy()
  const created: ReviewSession = await createdResp.json()
  const path = `/api/review-sessions/${created.id}`
  const get = async (): Promise<ReviewSession> => (await request.get(path)).json()

  await page.goto(`/?session=${created.id}`)
  await expect(page.locator('.save-state')).toHaveText('已保存到会话')

  // Single-click node opens unified right drawer; add a comment and a reply.
  await page.locator('.react-flow__node[data-id="upgrade-start"] .node-title').click()
  const drawer = page.locator('[data-composer][data-state="open"]')
  await drawer.getByRole('button', { name: '添加新批注', exact: true }).click()
  await drawer.getByLabel('问题与预期行为').fill('这是一条可以撤回的临时意见。')
  await drawer.getByRole('button', { name: '添加批注', exact: true }).click()
  await expect.poll(async () => (await get()).review.comments.length).toBe(1)

  const card = drawer.locator('.comment-card').first()
  await card.getByRole('button', { name: '回复讨论', exact: true }).click()
  await drawer.getByLabel('补充说明').fill('这是一条可以撤回的临时回复。')
  await drawer.getByRole('button', { name: '保存回复', exact: true }).click()
  await expect.poll(async () => (await get()).review.comments[0].replies?.length ?? 0).toBe(1)

  // Withdraw reply with 2-click inline confirmation.
  const replyCard = card.locator('.reply-card').first()
  await replyCard.getByRole('button', { name: '撤回回复', exact: true }).click()
  await replyCard.getByRole('button', { name: '确认撤回', exact: true }).click()
  await expect.poll(async () => (await get()).review.comments[0].replies?.length ?? 0).toBe(0)
  await expect(card.locator('.reply-card')).toHaveCount(0)

  // Withdraw comment with 2-click inline confirmation.
  await card.getByRole('button', { name: '撤回批注', exact: true }).click()
  await card.getByRole('button', { name: '确认撤回', exact: true }).click()
  await expect.poll(async () => (await get()).review.comments.length).toBe(0)
  await expect(drawer.locator('.comment-card')).toHaveCount(0)

  // Add a second comment and submit round: withdraw button must disappear once submitted.
  await drawer.getByRole('button', { name: '添加新批注', exact: true }).click()
  await drawer.getByLabel('问题与预期行为').fill('提交后应锁定不可撤回。')
  await drawer.getByRole('button', { name: '添加批注', exact: true }).click()
  await expect.poll(async () => (await get()).review.comments.length).toBe(1)

  await page.locator('.topbar').getByRole('button', { name: /^提交本轮/ }).click()
  await page.getByRole('button', { name: '提交给代理', exact: true }).click()
  await expect.poll(async () => (await get()).phase).toBe('feedback-ready')

  const inspector = await openInspector(page, 'comments')
  await expect(inspector.locator('.comment-card').first().getByRole('button', { name: '撤回批注', exact: true })).toHaveCount(0)
})

test('code evidence micro-footer jumps to Code diff and cites source ranges into comments', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.canvas')).toHaveAttribute('data-viewport-ready', 'true')

  const codeFoot = page.locator('.react-flow__node[data-id="upgrade-start"] .node-code-foot')
  await expect(codeFoot).toBeVisible()
  await codeFoot.click()

  const drawer = page.locator('[data-composer][data-state="open"]')
  await expect(drawer.getByRole('tab', { name: '代码 diff', exact: true })).toHaveAttribute('aria-selected', 'true')
  await drawer.getByRole('button', { name: '引用到批注', exact: true }).first().click()

  await expect(drawer.getByRole('tab', { name: '详情与讨论', exact: true })).toHaveAttribute('aria-selected', 'true')
  const textarea = drawer.getByLabel('问题与预期行为')
  await expect(textarea).toBeVisible()
  const value = await textarea.inputValue()
  expect(value).toMatch(/`[^`]+:\d+–\d+`/)
})

test('SSE live push updates open session immediately and task list shows session stats and filters', async ({ page, request }) => {
  const review = structuredClone(sampleReview)
  review.comments = []
  const createdResp = await request.post('/api/review-sessions', {
    data: { review, scope: { purpose: 'SSE 与摘要统计验证', context: 'redesign-e2e' } },
  })
  expect(createdResp.ok()).toBeTruthy()
  const created: ReviewSession = await createdResp.json()
  const path = `/api/review-sessions/${created.id}`

  await page.goto(`/?session=${created.id}`)
  await expect(page.locator('.save-state')).toHaveText('已保存到会话')
  await expect(page.locator('.save-state')).toHaveClass(/is-live/)

  // Externally push a comment via REST; SSE delivers it immediately without reloading.
  const comment = {
    id: 'sse-live-c1',
    body: '通过 SSE 实时送达的新意见。',
    targets: [{ kind: 'node', id: 'upgrade-start' }],
    status: 'open',
    createdAt: new Date().toISOString(),
    revision: created.review.revision,
  }
  const mutResp = await request.post(`${path}/mutations`, {
    data: {
      round: created.round,
      revision: created.review.revision,
      fingerprint: created.review.snapshot.fingerprint,
      mutations: [{ kind: 'add-comment', comment }],
    },
  })
  expect(mutResp.ok()).toBeTruthy()
  await expect(page.locator('.panel-toggle')).toContainText('1')
  await expect(page.locator('.react-flow__node[data-id="upgrade-start"] .node-comment-button')).toContainText('1')

  // Task manager shows summary stats and working status filters.
  const dialog = await openTasks(page)
  const entry = dialog.getByRole('article', { name: 'SSE 与摘要统计验证', exact: true })
  await expect(entry).toContainText('场景')
  await expect(entry).toContainText('1 待处理')
  await dialog.locator('.task-status-filter').getByRole('button', { name: '已归档', exact: true }).click()
  await expect(entry).toHaveCount(0)
  await dialog.locator('.task-status-filter').getByRole('button', { name: '进行中', exact: true }).click()
  await expect(entry).toBeVisible()
  await dialog.getByRole('button', { name: '关闭评审任务', exact: true }).click()

  // Explicit cross-port preference sync endpoint works cleanly.
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: '保存到本机服务', exact: true }).click()
  await expect(settings).toContainText('已保存到本机服务')
  await settings.getByRole('button', { name: '从本机服务载入', exact: true }).click()
  await expect(settings).toContainText('已从本机服务载入偏好')
  await closeSettings(page)
})
