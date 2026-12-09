import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, MessageSquare, PanelRight, Plus, X } from 'lucide-react'
import type { CommentDraft } from './types.ts'
import { translateError, useI18n } from './i18n.ts'
import { ariaShortcut, formatShortcut, resolvedShortcut, shortcutFromEvent } from './shortcuts.ts'
import type { ShortcutAction } from './shortcuts.ts'
import { useShortcutSettings } from './use-shortcuts.ts'

export type InspectionTab = 'comments' | 'code'
const inspectionTabs: { id: InspectionTab; label: string; actions: ShortcutAction[] }[] = [
  { id: 'comments', label: '详情与讨论', actions: ['showDetails', 'showDiscussion'] }, { id: 'code', label: '代码 diff', actions: ['showCode'] },
]

export default function CommentComposer({ draft, discussion, inspection, navigation, docked, position, onChange, onSave, onClose, onToggle, onBackToAll, allCommentsCount = 0, onInteract }: {
  draft: CommentDraft | null
  discussion?: { key: string; title: string; context: string; content: ReactNode; replyLabel?: string; onCollapse: () => void }
  inspection?: { key: string; title: string; context: string; tab: InspectionTab; onTabChange: (tab: InspectionTab) => void; detail: ReactNode; code: ReactNode; codeBadge?: number; commentCount?: number }
  navigation?: { index: number; total: number; busy: boolean; onPrevious: () => void; onNext: () => void }
  docked: boolean
  position: { left: number; top: number }
  onChange: (body: string) => void
  onSave: () => string | null
  onClose: () => void
  onToggle: () => void
  onBackToAll?: () => void
  allCommentsCount?: number
  onInteract: () => void
}) {
  const { t, locale } = useI18n()
  const { bindings } = useShortcutSettings()
  const id = useId()
  const container = useRef<HTMLElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const selection = useRef<{ start: number; end: number } | null>(null)
  const [error, setError] = useState('')
  const [codeKey, setCodeKey] = useState<string | undefined>()
  useEffect(() => { if (inspection?.tab === 'code') setCodeKey(inspection.key) }, [inspection?.key, inspection?.tab])
  const open = !!(draft || discussion || inspection)
  const [present, setPresent] = useState(open)
  const last = useRef({ draft, discussion, inspection, navigation, docked })
  if (open) last.current = { draft, discussion, inspection, navigation, docked }
  const shown = open ? { draft, discussion, inspection, navigation, docked } : last.current
  const surfaceDocked = shown.docked
  const animation = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const element = container.current
    if (!element) { animation.current?.cancel(); if (!open) setPresent(false); return }
    const style = getComputedStyle(element)
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    const near = { opacity: 0, transform: reduce ? 'none' : `translateY(${style.getPropertyValue('--thread-shift')}px) scale(${style.getPropertyValue('--thread-scale')})` }
    const rest = { opacity: 1, transform: 'none' }
    const from = present ? { opacity: style.opacity, transform: style.transform } : near
    animation.current?.cancel()
    setPresent(true)
    const current = element.animate([from, open ? rest : near], {
      duration: reduce ? 140 : Number(style.getPropertyValue(open ? '--thread-enter-ms' : '--thread-exit-ms')),
      easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'both',
    })
    animation.current = current
    void current.finished.then(() => { if (!open) setPresent(false); current.cancel() }).catch(() => {})
  }, [open, surfaceDocked, discussion?.key, inspection?.key])
  useEffect(() => () => animation.current?.cancel(), [])
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const finish = () => { if (reduced.matches && animation.current?.playState === 'running') animation.current.finish() }
    reduced.addEventListener('change', finish)
    return () => reduced.removeEventListener('change', finish)
  }, [])
  useEffect(() => {
    if (!open) return
    setError('')
    if (document.activeElement?.closest('.reading-navigation')) return
    if (draft && (!inspection || inspection.tab === 'comments')) {
      if (draft.replyTo || matchMedia('(min-width: 901px) and (pointer: fine)').matches) {
        input.current?.focus({ preventScroll: true })
      }
      const frame = requestAnimationFrame(() => input.current?.closest('.composer-footer')?.scrollIntoView({ block: 'nearest' }))
      return () => cancelAnimationFrame(frame)
    } else if ((discussion || inspection) && !document.activeElement?.matches('.react-flow__node, .react-flow__edge')) container.current?.focus({ preventScroll: true })
  }, [draft?.key, discussion?.key, inspection?.key])
  useLayoutEffect(() => {
    container.current?.querySelectorAll('.composer-comment-panel, .inspection-content').forEach(element => { element.scrollTop = 0 })
  }, [inspection?.key])
  useLayoutEffect(() => {
    if (selection.current && input.current) {
      input.current.focus({ preventScroll: true })
      input.current.setSelectionRange(selection.current.start, selection.current.end)
      selection.current = null
    }
  }, [docked])
  if (!open && (!present || surfaceDocked)) return null
  draft = shown.draft
  discussion = shown.discussion
  inspection = shown.inspection
  navigation = shown.navigation
  function save() { setError(onSave() ?? '') }
  const heading = inspection ?? discussion
  const commentsShown = !inspection || inspection.tab === 'comments'
  const progressPercent = navigation && navigation.total > 0 ? Math.round(((navigation.index + 1) / navigation.total) * 100) : 0

  return <section ref={container} className={`comment-composer ${surfaceDocked ? 'is-docked' : 'is-inline'}${discussion ? ' has-discussion' : ''}${inspection ? ' has-inspection' : ''}`} style={surfaceDocked ? undefined : position}
    role="dialog" aria-modal="false" aria-labelledby={`${id}-title`} tabIndex={heading ? -1 : undefined} data-composer data-composing={!!draft && commentsShown} data-tab={inspection?.tab} data-state={open ? 'open' : 'closing'} inert={!open} aria-hidden={!open || undefined}
    onPointerEnter={onInteract} onPointerDownCapture={onInteract} onFocusCapture={onInteract} onWheelCapture={onInteract}>
    <header className="composer-header">
      <div className="composer-header-start">
        {surfaceDocked && onBackToAll && <button type="button" className="button subtle drawer-back-btn" onClick={onBackToAll} aria-label={t('返回全部讨论')} title={t('返回全部讨论')}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{t('全部讨论')}{allCommentsCount > 0 ? ` (${allCommentsCount})` : ''}</span>
        </button>}
        <h3 id={`${id}-title`} className={surfaceDocked && onBackToAll ? 'screen-reader-only' : undefined}><MessageSquare size={15} aria-hidden="true" />{t(discussion ? '节点讨论' : draft?.replyTo ? '回复讨论' : draft?.basis === 'baseline' ? '基线 B 批注' : draft ? '流程批注' : '步骤阅读窗口')}</h3>
      </div>
      <div className="tool-group">
        <button className="button subtle icon-button" type="button" aria-label={t(surfaceDocked ? '返回图内编辑' : '移到侧栏编辑')} title={t(surfaceDocked ? '返回节点旁的浮窗' : '在右侧栏展开')} onPointerDown={event => event.preventDefault()} onClick={() => {
          if (input.current && document.activeElement === input.current) selection.current = { start: input.current.selectionStart, end: input.current.selectionEnd }
          onToggle()
        }}><PanelRight size={15} /></button>
        <button className="button subtle icon-button" type="button" aria-label={t(discussion ? '关闭讨论' : draft ? '关闭编辑器并保留草稿' : '关闭阅读窗口')} onClick={onClose}><X size={15} /></button>
      </div>
    </header>

    {navigation && <div className="review-queue-strip">
      <div className="review-queue-meta">
        <span>{t('逐条复核 · 第 {current} / {total} 条', { current: navigation.index + 1, total: navigation.total })}</span>
        <nav className="reading-navigation" aria-label={t('评审意见导航')} aria-busy={navigation.busy || undefined}>
          <button className="button subtle icon-button" type="button" aria-label={t('上一条评审意见')}
            title={bindings.previousReviewItem ? `${t('上一条评审意见')} · ${formatShortcut(bindings.previousReviewItem)}` : t('上一条评审意见')}
            aria-keyshortcuts={ariaShortcut(bindings.previousReviewItem) || undefined} disabled={navigation.busy || navigation.index <= 0}
            onPointerDown={event => event.preventDefault()} onClick={navigation.onPrevious}><ChevronLeft size={15} /></button>
          <span className="reading-navigation-progress" role="status" aria-live="polite" aria-atomic="true" aria-label={t('第 {current} 条，共 {total} 条意见', { current: navigation.index + 1, total: navigation.total })}>{navigation.index + 1} / {navigation.total}</span>
          <button className="button subtle icon-button" type="button" aria-label={t('下一条评审意见')}
            title={bindings.nextReviewItem ? `${t('下一条评审意见')} · ${formatShortcut(bindings.nextReviewItem)}` : t('下一条评审意见')}
            aria-keyshortcuts={ariaShortcut(bindings.nextReviewItem) || undefined} disabled={navigation.busy || navigation.index >= navigation.total - 1}
            onPointerDown={event => event.preventDefault()} onClick={navigation.onNext}><ChevronRight size={15} /></button>
        </nav>
      </div>
      <div className="review-queue-bar" aria-hidden="true"><span style={{ width: `${progressPercent}%` }} /></div>
    </div>}

    {heading && <div className={`discussion-heading${navigation ? ' has-navigation' : ''}`}>
      <p className="discussion-target" title={heading.title}>{heading.title}</p>
      <p className="discussion-context" title={heading.context}>{heading.context}</p>
    </div>}

    {inspection && <div className="inspection-tabs" role="tablist" aria-label={t('节点窗口内容')}>{inspectionTabs.map((tab, index) => {
      const shortcuts = tab.actions.map(action => bindings[action]).filter(Boolean)
      const count = tab.id === 'comments' ? inspection.commentCount : inspection.codeBadge
      return <button key={tab.id} type="button" role="tab" id={`${id}-tab-${tab.id}`}
        aria-label={t(tab.label)}
        title={shortcuts.length ? `${t(tab.label)} · ${shortcuts.map(binding => formatShortcut(binding)).join(' / ')}` : t(tab.label)}
        aria-keyshortcuts={shortcuts.map(binding => ariaShortcut(binding)).join(' ') || undefined}
        aria-selected={inspection.tab === tab.id} aria-controls={`${id}-panel-${tab.id}`} tabIndex={inspection.tab === tab.id ? 0 : -1}
        onClick={() => inspection.onTabChange(tab.id)} onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? (index + 1) % inspectionTabs.length : event.key === 'ArrowLeft' ? (index + inspectionTabs.length - 1) % inspectionTabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? inspectionTabs.length - 1 : null
          if (next === null) return
          event.preventDefault()
          inspection.onTabChange(inspectionTabs[next].id)
          document.getElementById(`${id}-tab-${inspectionTabs[next].id}`)?.focus({ preventScroll: true })
        }}>{t(tab.label)}{!!count && <span className="tab-count" aria-hidden="true">{count}</span>}</button>
    })}</div>}

    <div className="composer-comment-panel" role={inspection ? 'tabpanel' : undefined} id={`${id}-panel-comments`} aria-labelledby={inspection ? `${id}-tab-comments` : undefined} hidden={!commentsShown} tabIndex={inspection ? 0 : undefined}>
      {inspection && <div className="inspection-detail">{inspection.detail}</div>}
      {!discussion && draft && <p className="composer-targets">{draft.targets.length > 1 && <strong>{t('所选 {count} 项', { count: draft.targets.length })} · </strong>}{draft.labels.join(' · ')}</p>}
      {discussion && <div className="discussion-threads">{inspection && <h3 className="discussion-section-title">{t('讨论')}</h3>}{discussion.content}</div>}
      {!draft && !discussion && inspection && <div className="discussion-threads"><h3 className="discussion-section-title">{t('讨论')}</h3><div className="empty-state"><p>{t('此处还没有批注。')}</p></div></div>}
      <div className="composer-footer" hidden={!draft}>
        {draft && <form onSubmit={event => { event.preventDefault(); save() }}>
          {discussion?.replyLabel && <p className="discussion-reply-label">{discussion.replyLabel}</p>}
          <label htmlFor={`${id}-body`}>{t(draft.replyTo ? '补充说明' : '问题与预期行为')}</label>
          <textarea ref={input} id={`${id}-body`} rows={4} maxLength={10000} value={draft.body} aria-invalid={!!error} aria-describedby={`${id}-${error ? 'error' : 'hint'}`}
            placeholder={t(draft.replyTo ? '补充问题、处理结果或复核依据…' : '哪里不符合预期？希望怎样处理？')}
            onChange={event => { setError(''); onChange(event.target.value) }}
            onKeyDown={event => {
              if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              const binding = shortcutFromEvent(event.nativeEvent)
              if (binding && bindings.saveComment && resolvedShortcut(binding) === resolvedShortcut(bindings.saveComment)) { event.preventDefault(); save() }
            }} />
          {error && <p className="composer-error" id={`${id}-error`} role="alert">{translateError(error, locale)}</p>}
          <p className="composer-hint" id={`${id}-hint`}>{bindings.saveComment ? t('草稿自动保留 · {shortcut} 保存', { shortcut: formatShortcut(bindings.saveComment) }) : t('草稿自动保留')}</p>
          <div className="composer-actions">
            {discussion && <button className="button subtle collapse-reply" type="button" aria-expanded="true" onClick={discussion.onCollapse}>{t(draft.replyTo ? '收起回复' : '收起输入')}</button>}
            <button className="button primary" type="submit" disabled={!draft.body.trim()} aria-keyshortcuts={ariaShortcut(bindings.saveComment) || undefined}><Plus size={14} />{t(draft.replyTo ? '保存回复' : '添加批注')}</button>
          </div>
        </form>}
      </div>
    </div>
    {inspection && <div className="inspection-content inspection-code" role="tabpanel" id={`${id}-panel-code`} aria-labelledby={`${id}-tab-code`} hidden={inspection.tab !== 'code'} tabIndex={0}>{(inspection.tab === 'code' || codeKey === inspection.key) && inspection.code}</div>}
  </section>
}
