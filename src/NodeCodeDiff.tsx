import { useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { Check, ChevronDown, Copy, ExternalLink, FileCode2, MessageSquarePlus } from 'lucide-react'
import type { Evidence, ReviewDocument, Target } from './types.ts'
import { associationComparison, codePairKind, collectCodeReferences, pairCodeReferences, prioritizeCodePairs } from './code-diff.ts'
import type { CodePair } from './code-diff.ts'
import type { DiffContext } from './precompute.ts'
import type CodeDiffEditor from './CodeDiffEditor.tsx'
import { useI18n } from './i18n.ts'
import { ariaShortcut, formatShortcut } from './shortcuts.ts'
import { useShortcutSettings } from './use-shortcuts.ts'

let loadedEditor: typeof CodeDiffEditor | null = null

function DeferredCodeDiffEditor(props: ComponentProps<typeof CodeDiffEditor>) {
  const { t } = useI18n()
  const [Editor, setEditor] = useState(() => loadedEditor)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (Editor) return
    let active = true
    void import('./CodeDiffEditor.tsx').then(module => {
      loadedEditor = module.default
      if (active) setEditor(() => module.default)
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])
  return Editor ? <Editor {...props} /> : <p role={failed ? 'alert' : 'status'} className="code-diff-note">
    {t(failed ? '代码视图暂时无法打开，请刷新页面后重试。' : '正在加载代码对照…')}
  </p>
}

interface NodeCodeDiffProps {
  before?: ReviewDocument
  after: ReviewDocument
  targets: Target[]
  beforeLabel?: string
  afterLabel?: string
  precomputeContext?: DiffContext
  split: boolean
  onSplitChange: (split: boolean) => void
  onCiteCode?: (citation: string) => void
}

function editorUrlFor(repository: string, relPath: string, line: number): string | null {
  if (typeof window === 'undefined') return null
  const host = window.location.hostname
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return null
  if (!repository || (!repository.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(repository))) return null
  const base = repository.replace(/[\\/]+$/, '')
  const cleanRel = relPath.replace(/^\/+/, '')
  const joined = `${base}/${cleanRel}`
  return `vscode://file/${encodeURI(joined.replace(/^\//, ''))}:${line}`
}

function SourceLocation({ evidence, label }: { evidence?: Evidence; label: string }) {
  const { t } = useI18n()
  return <span className="code-source-location"><span>{label}</span>{evidence ? <code title={`${evidence.path}:${evidence.startLine}–${evidence.endLine}`} aria-label={t('{path}，第 {start} 至 {end} 行', { path: evidence.path, start: evidence.startLine, end: evidence.endLine })}>{evidence.startLine}–{evidence.endLine}</code> : <span>{t('未关联此片段')}</span>}</span>
}

function SourceText({ evidence, label }: { evidence: Evidence; label: string }) {
  const { t } = useI18n()
  return <section className="code-original" aria-label={t('{label}源码片段', { label })}>
    <SourceLocation evidence={evidence} label={label} />
    {evidence.code === undefined ? <p className="code-diff-note">{t('此版本未保存源码片段，只有文件位置。')}</p>
      : <div className="code-scroll" tabIndex={0} role="region" aria-label={t('{label}源码，起始行 {line}', { label, line: evidence.startLine })}><pre><code>{evidence.code || '\n'}</code></pre></div>}
  </section>
}

function Comparison({ pair, split, beforeLabel, afterLabel, hasBaseline, precomputeContext, onCiteLine }: {
  pair: CodePair; split: boolean; beforeLabel: string; afterLabel: string; hasBaseline: boolean; precomputeContext?: DiffContext; onCiteLine?: (line: number) => void
}) {
  const { t } = useI18n()
  const old = pair.before?.evidence
  const current = pair.after?.evidence
  const association = hasBaseline ? associationComparison(pair) : undefined
  if (!association && (old?.code === undefined || current?.code === undefined)) {
    const missingCode = old && old.code === undefined || current && current.code === undefined
    return <>
      <p className="code-diff-note">{t(missingCode ? '此评审未保存两侧源码片段。请从对应版本核验源码，重新发起包含代码快照的评审。'
          : pair.ambiguous ? '两侧片段无法唯一对应，以下按各版本保存的原文展示。'
            : !hasBaseline ? '尚未提供比较基线，以下展示当前版本保存的代码依据。'
              : current ? '当前版本关联了此片段；原版未关联，无法据此判断代码是否新增。'
                : '当前版本不再关联此片段，无法据此判断代码是否删除。')}</p>
      <div className={split && old && current ? 'code-diff-split' : 'code-source-stack'}>
        {old && <SourceText evidence={old} label={beforeLabel} />}
        {current && <SourceText evidence={current} label={afterLabel} />}
      </div>
    </>
  }
  return <>
    {association && <p className="code-diff-note">{t(current ? '新增关联片段：空白侧表示基线未关联此片段，不代表整个文件新增。' : '移除关联片段：空白侧表示当前版本未关联此片段，不代表整个文件删除。')}</p>}
    <div className="code-comparison-locations"><SourceLocation evidence={old} label={beforeLabel} /><span aria-hidden="true">→</span><SourceLocation evidence={current} label={afterLabel} /></div>
    <DeferredCodeDiffEditor before={association?.before ?? old!} after={association?.after ?? current!}
      beforeLabel={old ? beforeLabel : `${beforeLabel} · ${t('未关联此片段')}`} afterLabel={current ? afterLabel : `${afterLabel} · ${t('未关联此片段')}`}
      split={split} precomputedDiff={association?.diff} precomputeContext={association ? undefined : precomputeContext}
      onCiteLine={onCiteLine} />
  </>
}

function CodeSection({ pair, initialOpen, split, repository, onCiteCode, ...props }: {
  pair: CodePair; initialOpen: boolean; split: boolean; beforeLabel: string; afterLabel: string; hasBaseline: boolean; precomputeContext?: DiffContext; repository: string; onCiteCode?: (citation: string) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(initialOpen)
  const [layout, setLayout] = useState<boolean | null>(initialOpen ? split : null)
  const [copied, setCopied] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open || !body.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLayout(split)
    }, { rootMargin: '160px 0px' })
    observer.observe(body.current)
    return () => observer.disconnect()
  }, [open, split])
  const evidence = pair.after?.evidence ?? pair.before!.evidence
  const titles = [...new Set([...(pair.before?.nodeTitles ?? []), ...(pair.after?.nodeTitles ?? [])])]
  const multipleNodes = new Set([...(pair.before?.nodeIds ?? []), ...(pair.after?.nodeIds ?? [])]).size > 1
  const kind = props.hasBaseline ? codePairKind(pair) : 'current'
  const labels = { changed: '源码有差异', added: '新增关联片段', removed: '移除关联片段', unchanged: '片段内容相同', unavailable: '缺少源码片段', ambiguous: '片段配对待核对', current: '当前版本' }
  const locationText = `${evidence.path}:${evidence.startLine}–${evidence.endLine}`
  const editorHref = editorUrlFor(repository, evidence.path, evidence.startLine)

  function copyPath() {
    void navigator.clipboard?.writeText(`${evidence.path}:${evidence.startLine}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }).catch(() => {})
  }

  return <details className="code-evidence-section" data-code-change={kind} open={open} onToggle={event => {
    setOpen(event.currentTarget.open)
    if (!event.currentTarget.open) setLayout(null)
  }}>
    <summary>
      <FileCode2 size={15} aria-hidden="true" />
      <span className="code-summary-meta">
        <span className="code-summary-top">
          <strong>{evidence.symbol || evidence.path}</strong>
          <span className={`code-kind-pill is-${kind}`}>{t(labels[kind])}</span>
        </span>
        <small title={locationText}>{evidence.path}:{evidence.startLine}–{evidence.endLine}</small>
      </span>
      <ChevronDown size={14} className="code-summary-chevron" aria-hidden="true" />
    </summary>
    {open && <div ref={body} className="code-evidence-body" data-code-layout={layout === null ? 'pending' : layout ? 'split' : 'unified'} aria-busy={layout === null}>
      <div className="code-evidence-actions">
        <button type="button" className="button subtle" onClick={copyPath} aria-label={t('复制路径')} title={locationText}>
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{t(copied ? '已复制' : '复制路径')}</span>
        </button>
        {editorHref && <a className="button subtle" href={editorHref} title={t('在编辑器打开')}>
          <ExternalLink size={12} aria-hidden="true" />
          <span>{t('在编辑器打开')}</span>
        </a>}
        {onCiteCode && <button type="button" className="button subtle" onClick={() => onCiteCode(`\`${evidence.path}:${evidence.startLine}–${evidence.endLine}\``)}>
          <MessageSquarePlus size={12} aria-hidden="true" />
          <span>{t('引用到批注')}</span>
        </button>}
      </div>
      {multipleNodes && <p className="code-related-nodes">{titles.join(' · ')}</p>}
      {layout === null ? <p className="code-diff-note code-evidence-placeholder">{t('正在加载代码对照…')}</p> : <Comparison pair={pair} split={layout} onCiteLine={onCiteCode ? line => onCiteCode(`\`${evidence.path}:${line}\``) : undefined} {...props} />}
    </div>}
  </details>
}

export default function NodeCodeDiff({ before, after, targets, beforeLabel, afterLabel, precomputeContext, split, onSplitChange, onCiteCode }: NodeCodeDiffProps) {
  const { t } = useI18n()
  const { bindings } = useShortcutSettings()
  const binding = bindings.toggleCodeLayout
  const layoutShortcut = binding ? ` · ${formatShortcut(binding)}` : ''
  beforeLabel ??= t('修改前')
  afterLabel ??= t('当前版本')
  const pairs = useMemo(() => prioritizeCodePairs(pairCodeReferences(before ? collectCodeReferences(before, targets) : [], collectCodeReferences(after, targets))), [before, after, targets])
  if (!targets.length) return <div className="empty-state"><FileCode2 size={24} /><h3>{t('选择要核对的步骤')}</h3><p>{t('从节点打开代码页，查看它关联的源码片段。')}</p></div>
  if (!pairs.length) return <div className="empty-state"><FileCode2 size={24} /><h3>{t('尚未关联代码依据')}</h3><p>{t('请让代理为这些步骤补充源码位置，并在发布评审时保存对应版本的代码片段。')}</p></div>
  return <section className="node-code-diff" aria-label={t('相关代码 diff')}>
    <header className="code-diff-heading">
      <div className="code-diff-heading-text">
        <p title={`${before ? `${beforeLabel} · ${before.revision} · ${before.snapshot.commit}\n` : ''}${afterLabel} · ${after.revision} · ${after.snapshot.commit}`}>{before ? `${beforeLabel} → ${afterLabel}` : afterLabel}</p>
        <span className="code-diff-scope-hint">{t(targets.some(target => target.kind === 'edge') ? '仅比较连线两端节点的关联片段，范围见行号。' : '仅比较节点关联片段，范围见行号。')}</span>
      </div>
      <div className="code-diff-mode segmented-group" role="group" aria-label={t('代码对照布局')}>
        <span className="code-control-label">{t('布局')}</span>
        <button type="button" className="button" title={t('统一：在同一窗口显示删除与新增') + layoutShortcut} aria-keyshortcuts={split && binding ? ariaShortcut(binding) : undefined} aria-pressed={!split} onClick={() => onSplitChange(false)}>{t('统一')}</button>
        <button type="button" className="button" title={t('并排：左侧原版，右侧新版') + layoutShortcut} aria-keyshortcuts={!split && binding ? ariaShortcut(binding) : undefined} aria-pressed={split} onClick={() => onSplitChange(true)}>{t('并排')}</button>
      </div>
    </header>
    {pairs.map((pair, index) => <CodeSection key={pair.key} pair={pair} initialOpen={index === 0} split={split} beforeLabel={beforeLabel} afterLabel={afterLabel} hasBaseline={!!before} precomputeContext={precomputeContext} repository={after.snapshot.repository} onCiteCode={onCiteCode} />)}
  </section>
}
