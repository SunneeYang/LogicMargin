import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, Code2, Command, Compass, FileText, GitBranch, MessageSquare, Play, Search, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import type { ReviewDocument, Target } from './types.ts'
import { sceneEntryNodeIds } from './graph-index.ts'
import { useI18n } from './i18n.ts'

export type CommandItem = {
  id: string
  group: string
  title: string
  subtitle?: string
  badge?: string
  kind: 'node' | 'edge' | 'scene' | 'code' | 'comment' | 'action'
  keywords: string
  onSelect: () => void
}

export default function CommandPalette({
  open,
  onClose,
  review,
  currentSceneId,
  onSelectScene,
  onSelectTarget,
  onOpenCode,
  onOpenComment,
  onLocateEntry,
  onFitGraph,
  onStartReview,
  onToggleMode,
  onToggleFocus,
  onOpenSettings,
  onOpenTasks,
  hasComments,
}: {
  open: boolean
  onClose: () => void
  review: ReviewDocument
  currentSceneId: string
  onSelectScene: (sceneId: string) => void
  onSelectTarget: (target: Target) => void
  onOpenCode: (target: Target) => void
  onOpenComment: (commentId: string) => void
  onLocateEntry: () => void
  onFitGraph: () => void
  onStartReview: () => void
  onToggleMode: () => void
  onToggleFocus: () => void
  onOpenSettings: () => void
  onOpenTasks: () => void
  hasComments: boolean
}) {
  const { t } = useI18n()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      setQuery('')
      setActiveIndex(0)
      if (!dialog.open) dialog.showModal()
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  const allItems = useMemo<CommandItem[]>(() => {
    const sceneMap = new Map(review.scenes.map(scene => [scene.id, scene]))
    const entryByScene = new Map<string, Set<string>>()
    for (const scene of review.scenes) {
      const sNodes = review.nodes.filter(n => n.sceneId === scene.id)
      const sEdges = review.edges.filter(e => e.sceneId === scene.id)
      entryByScene.set(scene.id, sceneEntryNodeIds(sNodes, sEdges))
    }

    const items: CommandItem[] = []

    // Quick commands first when query is empty or matches
    const commands: Omit<CommandItem, 'group' | 'kind'>[] = [
      { id: 'cmd:entry', title: t('回到流程起点'), subtitle: t('定位当前场景入口步骤'), keywords: 'start entry 起点 入口 0', onSelect: onLocateEntry },
      { id: 'cmd:fit', title: t('显示完整流程'), subtitle: t('缩放以完整查看当前场景'), keywords: 'fit zoom 适应 全图', onSelect: onFitGraph },
      ...(hasComments ? [{ id: 'cmd:review', title: t('开始逐条复核'), subtitle: t('按顺序逐条定位并复核意见'), keywords: 'review queue 复核 批注', onSelect: onStartReview }] : []),
      { id: 'cmd:mode', title: t('切换浅色/深色模式'), subtitle: t('精装纸页 Light ↔ 深岩制图 Dark'), keywords: 'dark light theme 明暗 深色 浅色', onSelect: onToggleMode },
      { id: 'cmd:focus', title: t('专注画布'), subtitle: t('隐藏外围导航专注阅读流程图'), keywords: 'focus zen 专注 全屏', onSelect: onToggleFocus },
      { id: 'cmd:tasks', title: t('打开评审任务'), subtitle: t('切换或新建独立评审任务'), keywords: 'tasks sessions 任务 会话', onSelect: onOpenTasks },
      { id: 'cmd:settings', title: t('打开设置'), subtitle: t('外观、快捷键与版本更新'), keywords: 'settings preferences 设置 快捷键', onSelect: onOpenSettings },
    ]
    for (const cmd of commands) {
      items.push({ ...cmd, group: t('快捷命令'), kind: 'action' })
    }

    // Scenes
    review.scenes.forEach((scene, index) => {
      const count = review.nodes.filter(n => n.sceneId === scene.id).length
      items.push({
        id: `scene:${scene.id}`,
        group: t('流程场景项'),
        kind: 'scene',
        title: `${String(index + 1).padStart(2, '0')} ${scene.title}`,
        subtitle: scene.description || t('{count} 个步骤', { count }),
        badge: scene.id === currentSceneId ? t('当前') : undefined,
        keywords: `${scene.title} ${scene.description} ${scene.id}`,
        onSelect: () => onSelectScene(scene.id),
      })
    })

    // Nodes (entry nodes prioritized per scene)
    const sortedNodes = [...review.nodes].sort((a, b) => {
      const aEntry = entryByScene.get(a.sceneId)?.has(a.id) ? 0 : 1
      const bEntry = entryByScene.get(b.sceneId)?.has(b.id) ? 0 : 1
      if (a.sceneId === currentSceneId && b.sceneId !== currentSceneId) return -1
      if (b.sceneId === currentSceneId && a.sceneId !== currentSceneId) return 1
      return aEntry - bEntry
    })
    for (const node of sortedNodes) {
      const isEntry = entryByScene.get(node.sceneId)?.has(node.id)
      const sceneTitle = sceneMap.get(node.sceneId)?.title ?? node.sceneId
      items.push({
        id: `node:${node.id}`,
        group: t('流程步骤'),
        kind: 'node',
        title: node.title,
        subtitle: `${sceneTitle}${node.summary ? ` · ${node.summary}` : ''}`,
        badge: isEntry ? t('起点') : undefined,
        keywords: `${node.title} ${node.summary} ${node.detail} ${node.id} ${sceneTitle} ${isEntry ? '起点 entry start' : ''}`,
        onSelect: () => onSelectTarget({ kind: 'node', id: node.id }),
      })
    }

    // Source files / symbols
    const seenEvidence = new Set<string>()
    for (const node of review.nodes) {
      for (const ev of node.evidence) {
        const key = `${node.id}:${ev.path}:${ev.symbol}:${ev.startLine}`
        if (seenEvidence.has(key)) continue
        seenEvidence.add(key)
        items.push({
          id: `code:${key}`,
          group: t('源码文件'),
          kind: 'code',
          title: `${ev.path}:${ev.startLine}–${ev.endLine}`,
          subtitle: `${ev.symbol} · ${node.title}`,
          keywords: `${ev.path} ${ev.symbol} ${node.title}`,
          onSelect: () => onOpenCode({ kind: 'node', id: node.id }),
        })
      }
    }

    // Comments
    review.comments.forEach((comment, index) => {
      items.push({
        id: `comment:${comment.id}`,
        group: t('已有批注'),
        kind: 'comment',
        title: `#${index + 1} ${comment.body.slice(0, 72)}`,
        subtitle: comment.body.length > 72 ? comment.body : undefined,
        badge: t(comment.status === 'open' ? '待处理' : comment.status === 'needs-review' ? '待复核' : '已确认解决'),
        keywords: `${comment.body} #${index + 1} ${comment.status}`,
        onSelect: () => onOpenComment(comment.id),
      })
    })

    // Edges
    for (const edge of review.edges) {
      if (!edge.label && !edge.detail) continue
      const sceneTitle = sceneMap.get(edge.sceneId)?.title ?? edge.sceneId
      items.push({
        id: `edge:${edge.id}`,
        group: t('流转连线'),
        kind: 'edge',
        title: edge.label || edge.id,
        subtitle: `${sceneTitle}${edge.detail ? ` · ${edge.detail}` : ''}`,
        keywords: `${edge.label} ${edge.detail} ${sceneTitle}`,
        onSelect: () => onSelectTarget({ kind: 'edge', id: edge.id }),
      })
    }

    return items
  }, [review, currentSceneId, hasComments, t, onSelectScene, onSelectTarget, onOpenCode, onOpenComment, onLocateEntry, onFitGraph, onStartReview, onToggleMode, onToggleFocus, onOpenSettings, onOpenTasks])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allItems.slice(0, 24)
    const tokens = q.split(/\s+/).filter(Boolean)
    return allItems.filter(item => {
      const hay = `${item.title} ${item.subtitle ?? ''} ${item.keywords}`.toLowerCase()
      return tokens.every(token => hay.includes(token))
    }).slice(0, 32)
  }, [allItems, query])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  function runItem(item: CommandItem) {
    onClose()
    item.onSelect()
  }

  function iconFor(kind: CommandItem['kind']) {
    switch (kind) {
      case 'node': return <Compass size={14} aria-hidden="true" />
      case 'edge': return <GitBranch size={14} aria-hidden="true" />
      case 'scene': return <FileText size={14} aria-hidden="true" />
      case 'code': return <Code2 size={14} aria-hidden="true" />
      case 'comment': return <MessageSquare size={14} aria-hidden="true" />
      case 'action': return <Sparkles size={14} aria-hidden="true" />
    }
  }

  const grouped = useMemo(() => {
    const groups: { name: string; items: { item: CommandItem; index: number }[] }[] = []
    const byName = new Map<string, { name: string; items: { item: CommandItem; index: number }[] }>()
    filtered.forEach((item, index) => {
      let bucket = byName.get(item.group)
      if (!bucket) {
        bucket = { name: item.group, items: [] }
        byName.set(item.group, bucket)
        groups.push(bucket)
      }
      bucket.items.push({ item, index })
    })
    return groups
  }, [filtered])

  return createPortal(
    <dialog ref={dialogRef} className="command-palette-dialog" aria-label={t('搜索与命令面板')}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}>
      {open && <div className="command-palette">
        <div className="command-palette-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t('搜索流程节点、条件、源码文件、批注或命令…')}
            aria-label={t('搜索节点、源码或批注')}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActiveIndex(current => filtered.length ? (current + 1) % filtered.length : 0)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActiveIndex(current => filtered.length ? (current - 1 + filtered.length) % filtered.length : 0)
              } else if (event.key === 'Enter' && filtered[activeIndex]) {
                event.preventDefault()
                runItem(filtered[activeIndex])
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              }
            }}
          />
          {query && <button type="button" className="button subtle icon-button" aria-label={t('清除选择')} onClick={() => { setQuery(''); inputRef.current?.focus() }}><X size={14} /></button>}
          <kbd className="keycap">Esc</kbd>
        </div>
        <div className="command-palette-list" role="listbox" aria-label={t('搜索与命令面板')}>
          {!grouped.length && <p className="command-palette-empty">{t('没有匹配项，试试节点名、文件名或命令关键词。')}</p>}
          {grouped.map(group => <div key={group.name} className="command-palette-group">
            <div className="command-palette-group-title">{group.name}</div>
            {group.items.map(({ item, index }) => <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className={`command-palette-item${index === activeIndex ? ' is-active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => runItem(item)}>
              <span className="command-palette-icon">{iconFor(item.kind)}</span>
              <span className="command-palette-text">
                <strong>{item.title}</strong>
                {item.subtitle && <small>{item.subtitle}</small>}
              </span>
              {item.badge && <span className={`command-palette-badge${item.badge === t('起点') ? ' is-entry' : ''}`}>{item.badge === t('起点') && <Play size={9} fill="currentColor" aria-hidden="true" />}{item.badge}</span>}
              <ArrowRight size={13} className="command-palette-arrow" aria-hidden="true" />
            </button>)}
          </div>)}
        </div>
        <footer className="command-palette-footer">
          <span><Command size={12} aria-hidden="true" /> ↑↓</span>
          <span><SlidersHorizontal size={12} aria-hidden="true" /> Enter</span>
        </footer>
      </div>}
    </dialog>,
    document.body,
  )
}
