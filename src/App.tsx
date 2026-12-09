import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowRight, Check, ChevronDown, Circle, FolderKanban, Info, ListChecks, MessageSquare, Minimize2, MousePointer2, PanelLeftClose, PanelLeftOpen, Plus, Search, Upload, X } from 'lucide-react'
import logoUrl from './assets/logo.svg'
import type { CommentDraft, CommentStatus, ReviewChanges, ReviewDocument, ReviewRecord, Target } from './types.ts'
import { addComment, addReply, deleteDiscussion as removeDiscussion, editDiscussion as updateDiscussion, getChanges, parseReview, rebaseReview, serializeReview, setCommentStatus, targetExists, targetLabel, targetSceneId } from './model.ts'
import { createApprovalRecord, createFeedbackPackage, draftKey, editableLocalDiscussion, makeDraft, parseDrafts, parseRecordHistory, parseReviewRecord, pendingFeedback, withDraft } from './workspace.ts'
import GraphCanvas from './GraphCanvas.tsx'
import type { GraphCanvasHandle } from './GraphCanvas.tsx'
import CommentComposer from './CommentComposer.tsx'
import type { InspectionTab } from './CommentComposer.tsx'
import CommandPalette from './CommandPalette.tsx'
import TargetDetails from './TargetDetails.tsx'
import NodeCodeDiff from './NodeCodeDiff.tsx'
import type { DiffContext } from './precompute.ts'
import SidebarResize, { useSidebarWidths } from './SidebarResize.tsx'
import { sampleReview } from './sample.ts'
import { useReviewSession } from './useReviewSession.ts'
import type { CurrentSession, SessionSummary } from './session-types.ts'
import { getRevisionChanges, graphVersionLabel } from './revisions.ts'
import { cleanupSession, currentPendingFeedback, listSessions, recordRequest, sessionRequest } from './session-client.ts'
import RevisionControls, { RevisionChangesPanel } from './RevisionControls.tsx'
import CommentThreads from './CommentThreads.tsx'
import AppearanceMenu, { readColorMode, setGlobalColorMode, toggleEffectiveColorMode } from './AppearanceMenu.tsx'
import { setLocale, translateError, useI18n } from './i18n.ts'
import { ariaShortcut, formatShortcut } from './shortcuts.ts'
import type { ShortcutAction } from './shortcuts.ts'
import { hydrateShortcutBindings, useShortcutSettings, useShortcuts } from './use-shortcuts.ts'
import { fetchServerPreferences, saveServerPreferences } from './preferences.ts'

type Message = string | { source: string; error: string }

const SESSION_ID = new URLSearchParams(window.location.search).get('session')
const STORAGE_PREFIX = 'logic-margin:review:'
const ACTIVE_KEY = 'logic-margin:active'
const DRAFTS_KEY = SESSION_ID ? `logic-margin:session:${SESSION_ID}:drafts` : 'logic-margin:drafts'
const HISTORY_KEY = 'logic-margin:record-history'
const CODE_LAYOUT_KEY = 'logic-margin:code-layout'
const MINIMAP_KEY = 'logic-margin:minimap'
const NODE_CODE_KEY = 'logic-margin:node-code'
const TASK_PIPELINE_PATH = '/reviews/task-pipeline.logic-margin.json'
const HAS_BUNDLED_PIPELINE_REVIEW = import.meta.env.VITE_LOGIC_MARGIN_PACKAGED !== 'true'
const EMPTY_CHANGES: ReviewChanges = { added: [], changed: [], removed: [] }
const statusLabels: Record<CommentStatus, string> = { open: '待处理', resolved: '已确认解决', 'needs-review': '待复核' }
const kindLabels = { action: '操作', decision: '判断', result: '结果', failure: '失败出口' }
const phaseLabels = { 'awaiting-review': '等待你评审', 'feedback-ready': '本轮已提交，等待代理接收', 'agent-working': '代理已接收意见', approved: '本轮已通过' }
const keyOf = (target: Target) => `${target.kind}:${target.id}`
const filename = (name: string) => name.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(0, 150)

function download(text: string, name: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function readCache<T>(key: string, parse: (value: unknown) => T, fallback: T) {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key)
    return { value: raw === null ? fallback : parse(JSON.parse(raw)), recovery: null as string | null, error: '' }
  } catch (error) {
    return { value: fallback, recovery: raw, error: error instanceof Error ? error.message : '存储不可用' }
  }
}

function closeMenus() {
  document.querySelectorAll<HTMLDetailsElement>('details.workspace-menu[open]').forEach(menu => { menu.open = false })
}

function readWorkspace() {
  let activeId = sampleReview.id
  try { activeId = localStorage.getItem(ACTIVE_KEY) ?? activeId } catch { /* readCache reports unavailable storage. */ }
  return {
    review: readCache(SESSION_ID ? `logic-margin:session:${SESSION_ID}:unused` : STORAGE_PREFIX + activeId, parseReview, sampleReview),
    drafts: readCache(DRAFTS_KEY, parseDrafts, []),
    history: readCache(SESSION_ID ? `logic-margin:session:${SESSION_ID}:unused-history` : HISTORY_KEY, parseRecordHistory, []),
  }
}

export default function App() {
  const { t, locale } = useI18n()
  const { bindings } = useShortcutSettings()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  function shortcutProps(action: ShortcutAction, label: string) {
    const binding = bindings[action]
    return { title: binding ? `${label} · ${formatShortcut(binding)}` : label, 'aria-keyshortcuts': binding ? ariaShortcut(binding) : undefined }
  }
  function changeSettingsOpen(open: boolean) {
    if (open) closeMenus()
    setSettingsOpen(open)
  }
  const renderMessage = (message: Message) => typeof message === 'string' ? translateError(message, locale) : t(message.source, { error: translateError(message.error, locale) })
  function displayTargetLabel(document: ReviewDocument, target: Target) {
    return targetLabel(document, target, t)
  }
  const [initial] = useState(readWorkspace)
  const [review, setReview] = useState(initial.review.value)
  const latestReview = useRef(review)
  latestReview.current = review
  const [drafts, setDrafts] = useState<CommentDraft[]>(initial.drafts.value)
  const draftsRef = useRef(drafts)
  draftsRef.current = drafts
  const [history, setHistory] = useState<ReviewRecord[]>(initial.history.value)
  const historyRef = useRef(history)
  historyRef.current = history
  const [recovery, setRecovery] = useState({ review: initial.review.recovery, drafts: initial.drafts.recovery, history: initial.history.recovery })
  const [notice, setNotice] = useState<Message>(Object.values(initial).some(item => item.error) ? '本地记录读取失败，原始数据已保留；请先备份损坏记录。' : '')
  const [status, setStatus] = useState('')
  const [saveState, setSaveState] = useState('本地保存')
  const [draftSaveError, setDraftSaveError] = useState('')
  const [historySaveError, setHistorySaveError] = useState('')
  const [sceneId, setSceneId] = useState(review.scenes[0].id)
  const [selection, setSelection] = useState<Target[]>([])
  const [tab, setTab] = useState<'detail' | 'comments' | 'drafts' | 'changes'>('comments')
  const [viewRound, setViewRound] = useState<number | null>(null)
  const [viewBaseline, setViewBaseline] = useState(false)
  const [comparisonSource, setComparisonSource] = useState<'baseline' | 'previous'>('baseline')
  const [comparisonError, setComparisonError] = useState('')
  const receivedRound = useRef(0)
  const [panelOpen, setPanelOpen] = useState(false)
  const [navOpen, setNavOpen] = useState(() => matchMedia('(min-width: 901px)').matches)
  const [compactToolbar, setCompactToolbar] = useState(() => matchMedia('(max-width: 900px)').matches)
  useEffect(() => {
    const compact = matchMedia('(max-width: 900px)')
    const update = () => { setCompactToolbar(compact.matches); if (compact.matches) setNavOpen(false) }
    compact.addEventListener('change', update)
    return () => compact.removeEventListener('change', update)
  }, [])
  const [focusMode, setFocusMode] = useState(false)
  const infoRef = useRef<HTMLDetailsElement>(null)
  const [filter, setFilter] = useState<'all' | CommentStatus | null>(null)
  const [threadId, setThreadId] = useState<string | null>(null)
  const [continuous, setContinuous] = useState(false)
  const [reviewQueue, setReviewQueue] = useState<string[]>([])
  const [navigationBusy, setNavigationBusy] = useState(false)
  const navigationSequence = useRef(0)
  const navigationRound = useRef<number | null>(null)
  const pendingThreadScroll = useRef<string | null>(null)
  const readerPosition = useRef<{ left: number; top: number } | null>(null)
  const resetReviewNavigation = useCallback(() => {
    navigationSequence.current++
    setReviewQueue([]); setNavigationBusy(false); setContinuous(false); readerPosition.current = null; navigationRound.current = null; pendingThreadScroll.current = null
  }, [])
  const [composer, setComposer] = useState<CommentDraft | null>(null)
  const [discussionTargets, setDiscussionTargets] = useState<Target[] | null>(null)
  const [windowTab, setWindowTab] = useState<InspectionTab>('comments')
  const [flowPulse, setFlowPulse] = useState(0)
  const pulseSequence = useRef(0)
  const stopFlow = useCallback(() => setFlowPulse(0), [])
  const replayFlow = useCallback(() => setFlowPulse(++pulseSequence.current), [])
  const [docked, setDocked] = useState(false)
  const windowTargets = discussionTargets ?? composer?.targets ?? null
  const windowTargetsRef = useRef(windowTargets)
  windowTargetsRef.current = windowTargets
  const windowDocked = docked && !!windowTargets
  const sidebarWidths = useSidebarWidths(navOpen && !focusMode, panelOpen && !focusMode)
  const [point, setPoint] = useState<{ x: number; y: number } | undefined>()
  const [position, setPosition] = useState({ left: 12, top: 12 })
  const origin = useRef<HTMLElement | null>(null)
  const discussionOrigin = useRef<HTMLElement | null>(null)
  const [mode, setMode] = useState<'pan' | 'select'>('pan')
  const [codeSplit, setCodeSplit] = useState(() => {
    try { return localStorage.getItem(CODE_LAYOUT_KEY) !== 'unified' }
    catch { return true }
  })
  const changeCodeSplit = useCallback((split: boolean) => {
    setCodeSplit(split)
    try { localStorage.setItem(CODE_LAYOUT_KEY, split ? 'split' : 'unified') }
    catch { /* Reading preferences stay usable when storage is unavailable. */ }
  }, [])
  const [showMinimap, setShowMinimap] = useState(() => {
    try { return localStorage.getItem(MINIMAP_KEY) === 'true' }
    catch { return false }
  })
  const changeShowMinimap = useCallback((show: boolean) => {
    setShowMinimap(show)
    try { localStorage.setItem(MINIMAP_KEY, String(show)) }
    catch { /* Ignore unavailable storage */ }
  }, [])
  const [showNodeCode, setShowNodeCode] = useState(() => {
    try { return localStorage.getItem(NODE_CODE_KEY) !== 'false' }
    catch { return true }
  })
  const changeShowNodeCode = useCallback((show: boolean) => {
    setShowNodeCode(show)
    try { localStorage.setItem(NODE_CODE_KEY, String(show)) }
    catch { /* Ignore unavailable storage */ }
  }, [])
  const [importChanges, setChanges] = useState(EMPTY_CHANGES)
  const [submitting, setSubmitting] = useState(false)
  const [loadingTaskPipeline, setLoadingTaskPipeline] = useState(false)
  const [sessionAction, setSessionAction] = useState(false)
  const [tasksOpen, setTasksOpen] = useState(false)
  const [tasks, setTasks] = useState<SessionSummary[]>([])
  const [taskFilter, setTaskFilter] = useState<'all' | 'active' | 'approved' | 'archived'>('all')
  const [taskPurpose, setTaskPurpose] = useState('')
  const [taskContext, setTaskContext] = useState('')
  const [taskAutoArchive, setTaskAutoArchive] = useState(false)
  const [taskError, setTaskError] = useState('')
  const [taskBusy, setTaskBusy] = useState(false)
  const [deletingTask, setDeletingTask] = useState<string | null>(null)
  const tasksDialog = useRef<HTMLDialogElement>(null)
  const importSequence = useRef(0)
  const exampleController = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const graph = useRef<GraphCanvasHandle>(null)

  const savePreferencesToServer = useCallback(async () => {
    try {
      const ok = await saveServerPreferences({
        mode: readColorMode(),
        locale,
        codeSplit,
        showMinimap,
        showNodeCode,
        shortcuts: { ...bindings },
        sidebarLeft: Math.round(sidebarWidths.left),
        sidebarRight: Math.round(sidebarWidths.right),
      })
      return ok ? '已保存到本机服务' : '本机服务暂不可用'
    } catch {
      return '本机服务暂不可用'
    }
  }, [locale, codeSplit, showMinimap, showNodeCode, bindings, sidebarWidths.left, sidebarWidths.right])

  const loadPreferencesFromServer = useCallback(async () => {
    try {
      const prefs = await fetchServerPreferences()
      if (!prefs) return '本机服务暂不可用'
      if (!Object.keys(prefs).length) return '本机服务尚未保存偏好'
      if (prefs.mode === 'system' || prefs.mode === 'light' || prefs.mode === 'dark') setGlobalColorMode(prefs.mode)
      if (prefs.locale === 'zh-CN' || prefs.locale === 'en') setLocale(prefs.locale)
      if (typeof prefs.codeSplit === 'boolean') changeCodeSplit(prefs.codeSplit)
      if (typeof prefs.showMinimap === 'boolean') changeShowMinimap(prefs.showMinimap)
      if (typeof prefs.showNodeCode === 'boolean') changeShowNodeCode(prefs.showNodeCode)
      if (prefs.shortcuts && typeof prefs.shortcuts === 'object') hydrateShortcutBindings(prefs.shortcuts)
      if (typeof prefs.sidebarLeft === 'number' || typeof prefs.sidebarRight === 'number') {
        sidebarWidths.hydrate(prefs.sidebarLeft, prefs.sidebarRight)
      }
      return '已从本机服务载入偏好'
    } catch {
      return '本机服务暂不可用'
    }
  }, [changeCodeSplit, changeShowMinimap, changeShowNodeCode, sidebarWidths])

  const canNavigateReview = useCallback(() => {
    const input = document.querySelector<HTMLTextAreaElement>('.discussion-edit[data-unsaved="true"] textarea')
    if (!input) return true
    setStatus('请先保存或取消当前讨论修改，再切换意见。')
    if (input.closest('[data-composer]')) setWindowTab('comments')
    requestAnimationFrame(() => input.focus({ preventScroll: true }))
    return false
  }, [])
  const unresolved = useMemo(() => review.comments.filter(comment => comment.status !== 'resolved'), [review.comments])
  const currentDrafts = drafts.filter(draft => draft.documentId === review.id && draft.revision === review.revision && draft.fingerprint === review.snapshot.fingerprint)
  const selectedComments = useMemo(() => {
    const targets = new Set(selection.map(keyOf))
    return review.comments.filter(comment => (!viewBaseline || comment.basis === 'baseline') && comment.targets.some(target => targets.has(keyOf(target))))
  }, [review.comments, selection, viewBaseline])
  const discussionComments = useMemo(() => {
    if (!windowTargets) return []
    const targets = new Set(windowTargets.map(keyOf))
    return review.comments.filter(comment => (!viewBaseline || comment.basis === 'baseline') && comment.targets.some(target => targets.has(keyOf(target))))
  }, [review.comments, windowTargets, viewBaseline])
  const commentOrder = useMemo(() => review.comments.map(comment => comment.id), [review.comments])
  const reviewIdentity = useMemo(() => SESSION_ID ? '' : JSON.stringify(parseReview(review)), [review])
  const localApproved = useMemo(() => history.some(record => record.kind === 'logic-margin-approval' && JSON.stringify(record.review) === reviewIdentity), [history, reviewIdentity])
  const graphSelection = useCallback((targets: Target[]) => {
    if (!canNavigateReview()) return
    setSelection(targets)
    const activeTargets = windowTargetsRef.current
    if (!activeTargets || targets.length !== 1 || targets[0].kind !== 'node' || activeTargets.length === 1 && keyOf(activeTargets[0]) === keyOf(targets[0])) return
    discussionOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    resetReviewNavigation(); setComposer(null); setDiscussionTargets(targets); setThreadId(null); setPoint(undefined)
  }, [resetReviewNavigation, canNavigateReview])
  const receiveSession = useCallback((next: CurrentSession) => {
    if (receivedRound.current && receivedRound.current !== next.round) {
      resetReviewNavigation(); setViewRound(null); setViewBaseline(false); setSelection([]); setComposer(null); setDiscussionTargets(null); setSubmitting(false)
    }
    receivedRound.current = next.round
    if (next.baselineReview && next.round === 1) setViewBaseline(true)
    latestReview.current = next.review; setReview(next.review)
  }, [resetReviewNavigation])
  const session = useReviewSession(SESSION_ID, receiveSession)
  useEffect(() => {
    const dialog = tasksDialog.current
    if (tasksOpen && dialog && !dialog.open) dialog.showModal()
    else if (!tasksOpen && dialog?.open) dialog.close()
  }, [tasksOpen, session.availability])
  const pending = useMemo(() => session.session ? currentPendingFeedback(review, session.session) : pendingFeedback(review, history), [review, history, session.session])
  const approved = session.session ? session.session.phase === 'approved' && review === session.session.review : localApproved
  const activeRound = session.session && viewRound !== null && session.session.snapshots.some(snapshot => snapshot.round === viewRound) ? viewRound : session.session?.round ?? 1
  const previousRound = session.session?.snapshots.at(-1)?.publication?.baseRound ?? (session.session?.round ?? 1) - 1
  const taskBaseline = review.baseline ?? session.baseline ?? undefined
  const hasTaskBaseline = !!(review.baseline || session.session?.baseline)
  const comparingBaseline = hasTaskBaseline && comparisonSource === 'baseline'
  const baselineReview = comparingBaseline ? taskBaseline : session.snapshots.get(previousRound)
  const baseline = baselineReview ? { review: baselineReview, label: t(comparingBaseline ? '基线 B' : graphVersionLabel(session.session ?? {}, previousRound)) } : undefined
  const roundHistorical = !!session.session && activeRound !== session.session.round
  const historical = roundHistorical
  const baselinePlanning = !!session.session?.baselineReview && session.session.round === 1
  const roundLabel = useCallback((round: number) => t(graphVersionLabel(session.session ?? {}, round)), [session.session?.baselineReview, t])
  const completeReview = taskBaseline ? { ...review, baseline: taskBaseline } : review
  const validDrafts = currentDrafts.filter(draft => draft.replyTo ? review.comments.some(comment => comment.id === draft.replyTo) : draft.targets.every(target => targetExists(draft.basis === 'baseline' && taskBaseline ? taskBaseline : review, target)))
  const displayReview = useMemo(() => {
    if (viewBaseline && taskBaseline) return { ...taskBaseline, comments: review.comments.filter(comment => comment.basis === 'baseline' && comment.targets.some(target => targetExists(taskBaseline, target))) }
    const snapshot = roundHistorical ? session.snapshots.get(activeRound) : undefined
    if (!snapshot || !session.session) return review
    const origins = new Map(session.session.commentOrigins.map(item => [item.commentId, item.round]))
    return { ...snapshot, comments: review.comments.filter(comment => (origins.get(comment.id) ?? Infinity) <= activeRound && comment.targets.some(target => targetExists(snapshot, target))) }
  }, [viewBaseline, taskBaseline, roundHistorical, session.snapshots, session.session, activeRound, review])
  const sessionChanges = useMemo(() => baselineReview ? getRevisionChanges(baselineReview, review) : undefined, [baselineReview, review])
  const changes = sessionChanges ?? importChanges
  const graphChanges = viewBaseline || (roundHistorical && (comparingBaseline || activeRound !== previousRound)) ? EMPTY_CHANGES : changes
  const publication = session.session?.snapshots.find(snapshot => snapshot.round === session.session!.round)?.publication
  const publicationPending = session.session?.phase === 'agent-working' || session.session?.phase === 'feedback-ready'
  const scene = displayReview.scenes.find(item => item.id === sceneId) ?? displayReview.scenes[0]
  const canvasKey = JSON.stringify([SESSION_ID ?? review.id, viewBaseline ? ['baseline', taskBaseline?.snapshot.fingerprint] : session.session ? activeRound : [review.revision, review.snapshot.fingerprint], scene.id])
  const selectedNode = selection.length === 1 && selection[0].kind === 'node' ? displayReview.nodes.find(node => node.id === selection[0].id) : undefined
  const selectedEdge = selection.length === 1 && selection[0].kind === 'edge' ? displayReview.edges.find(edge => edge.id === selection[0].id) : undefined
  const displaySaveState = SESSION_ID ? session.saveState : saveState
  const sessionBlocked = !!SESSION_ID && (!session.ready || !!session.error || session.busy || sessionAction || session.availability !== 'active' || (hasTaskBaseline && !taskBaseline))
  const reviewBlocked = sessionBlocked || historical || publicationPending || baselinePlanning
  const reviewEntryCount = unresolved.length || review.comments.length
  const reviewEntryLabel = unresolved.length ? reviewBlocked ? '查看意见' : '开始复核' : '查看讨论'
  const needsReviewCount = unresolved.filter(comment => comment.status === 'needs-review').length
  const activeFilter = filter ?? (!approved && needsReviewCount ? 'needs-review' : 'all')
  const commentCounts = { all: review.comments.length, open: unresolved.length - needsReviewCount, 'needs-review': needsReviewCount, resolved: review.comments.length - unresolved.length }
  const visibleComments = useMemo(() => review.comments.filter(comment => activeFilter === 'all' || comment.status === activeFilter), [review.comments, activeFilter])
  const editableDiscussion = useMemo(() => SESSION_ID ? session.session?.editableDiscussion ?? { comments: [], replies: [] }
    : editableLocalDiscussion(review, history), [review, history, session.session])

  // Per-scene status telemetry for the Left Scene Rail ("审阅微轨")
  const sceneStats = useMemo(() => {
    const stats = new Map<string, { steps: number; open: number; needsReview: number; totalComments: number; changed: number }>()
    for (const item of displayReview.scenes) {
      stats.set(item.id, { steps: 0, open: 0, needsReview: 0, totalComments: 0, changed: 0 })
    }
    for (const node of displayReview.nodes) {
      const entry = stats.get(node.sceneId)
      if (entry) entry.steps++
    }
    for (const comment of review.comments) {
      const touched = new Set<string>()
      for (const target of comment.targets) {
        const sId = targetSceneId(displayReview, target)
        if (sId) touched.add(sId)
      }
      for (const sId of touched) {
        const entry = stats.get(sId)
        if (!entry) continue
        entry.totalComments++
        if (comment.status === 'needs-review') entry.needsReview++
        else if (comment.status === 'open') entry.open++
      }
    }
    for (const target of [...graphChanges.added, ...graphChanges.changed, ...graphChanges.removed]) {
      const sId = targetSceneId(displayReview, target)
      const entry = sId ? stats.get(sId) : undefined
      if (entry) entry.changed++
    }
    return stats
  }, [displayReview, review.comments, graphChanges])

  // Count linked code files for the active inspected targets
  const windowEvidenceCount = useMemo(() => {
    if (!windowTargets?.length) return 0
    const seen = new Set<string>()
    for (const target of windowTargets) {
      if (target.kind === 'node') {
        const node = displayReview.nodes.find(item => item.id === target.id)
        for (const ev of node?.evidence ?? []) seen.add(`${ev.path}:${ev.symbol}:${ev.startLine}`)
      } else if (target.kind === 'edge') {
        const edge = displayReview.edges.find(item => item.id === target.id)
        if (edge) {
          for (const nid of [edge.source, edge.target]) {
            const node = displayReview.nodes.find(item => item.id === nid)
            for (const ev of node?.evidence ?? []) seen.add(`${ev.path}:${ev.symbol}:${ev.startLine}`)
          }
        }
      }
    }
    return seen.size
  }, [windowTargets, displayReview])

  useEffect(() => {
    if (filter === null && panelOpen && tab === 'comments' && (!SESSION_ID || session.ready)) setFilter(activeFilter)
  }, [filter, panelOpen, tab, session.ready, activeFilter])
  const hasFeedback = pending.length > 0
  const canApprove = !reviewBlocked && !sessionAction && !unresolved.length && !approved
  const finishLabel = baselinePlanning ? '提交改造意见' : hasFeedback ? '提交本轮' : approved ? '本轮已通过' : needsReviewCount ? '复核本轮' : unresolved.length ? '查看待处理意见' : '完成审查'
  const codeBefore = viewBaseline ? undefined : comparingBaseline ? taskBaseline : session.snapshots.get(activeRound - 1)
  const codePrecompute: DiffContext | undefined = session.session && codeBefore && !viewBaseline ? {
    sessionId: session.session.id,
    beforeSnapshot: comparingBaseline ? { kind: 'baseline' } : { kind: 'round', round: activeRound - 1 },
    afterSnapshot: { kind: 'round', round: activeRound },
  } : undefined
  const [codeError, setCodeError] = useState('')
  useEffect(() => {
    setCodeError('')
    if (windowTab !== 'code' || !windowTargets || viewBaseline || comparingBaseline || !session.session || activeRound <= 1) return
    let active = true
    void session.loadSnapshot(activeRound - 1).catch(error => { if (active) setCodeError(error instanceof Error ? error.message : '读取代码比较版本失败') })
    return () => { active = false }
  }, [windowTab, !!windowTargets, viewBaseline, comparingBaseline, activeRound, session.loadSnapshot])

  useEffect(stopFlow, [scene.id, stopFlow])
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const stop = () => { if (document.hidden || reduced.matches) stopFlow() }
    document.addEventListener('visibilitychange', stop)
    reduced.addEventListener('change', stop)
    return () => { document.removeEventListener('visibilitychange', stop); reduced.removeEventListener('change', stop) }
  }, [stopFlow])

  useEffect(() => {
    const viewport = window.visualViewport
    const update = () => {
      document.documentElement.style.setProperty('--app-height', `${viewport?.height ?? innerHeight}px`)
      document.documentElement.style.setProperty('--viewport-top', `${viewport?.offsetTop ?? 0}px`)
    }
    update()
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => { viewport?.removeEventListener('resize', update); viewport?.removeEventListener('scroll', update); window.removeEventListener('resize', update) }
  }, [])

  useEffect(() => {
    if (!navOpen || !compactToolbar || focusMode) return
    const navigation = document.getElementById('scene-navigation')
    if (!navigation) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const background = [...document.querySelectorAll<HTMLElement>('.topbar, .review-main, .inspector, .comment-composer')]
    background.forEach(element => { element.inert = true })
    navigation.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const items = [...navigation.querySelectorAll<HTMLButtonElement>('button')]
      const next = event.shiftKey ? items.at(-1) : items[0]
      if (document.activeElement === (event.shiftKey ? items[0] : items.at(-1))) { event.preventDefault(); next?.focus() }
    }
    navigation.addEventListener('keydown', trap)
    return () => {
      background.forEach(element => { element.inert = false })
      navigation.removeEventListener('keydown', trap)
      previous?.focus({ preventScroll: true })
    }
  }, [navOpen, compactToolbar, focusMode, session.ready])

  const loadComparison = useCallback(async () => {
    setComparisonError('')
    try {
      if (comparingBaseline && session.session?.baseline) await session.loadBaseline()
      else if (previousRound >= 1 && session.session) await session.loadSnapshot(previousRound)
    } catch (error) { setComparisonError(error instanceof Error ? error.message : '读取修改前流程失败') }
  }, [comparingBaseline, session.session?.id, session.session?.baseline?.snapshot.fingerprint, previousRound, session.loadBaseline, session.loadSnapshot])
  useEffect(() => { void loadComparison() }, [loadComparison])

  useEffect(() => {
    if (SESSION_ID) return
    if (recovery.review !== null) { setSaveState('保存已暂停'); return }
    try {
      localStorage.setItem(STORAGE_PREFIX + review.id, JSON.stringify(review))
      localStorage.setItem(ACTIVE_KEY, review.id)
      setSaveState('已保存到本机')
    } catch { setSaveState('本地保存失败，请导出') }
  }, [review, recovery.review])
  useEffect(() => {
    if (recovery.drafts !== null) return
    try { localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts)); setDraftSaveError('') }
    catch { setDraftSaveError('草稿保存失败，请导出草稿后再离开。') }
  }, [drafts, recovery.drafts])
  useEffect(() => {
    if (SESSION_ID) return
    if (recovery.history !== null) return
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); setHistorySaveError('') }
    catch { setHistorySaveError('评审记录保存失败，请保留已下载的意见包或通过记录。') }
  }, [history, recovery.history])
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 5000)
    return () => clearTimeout(timer)
  }, [status])

  const reposition = useCallback(() => {
    const targets = discussionTargets ?? composer?.targets
    if (!targets || docked) return
    const anchored = readerPosition.current
    const rect = anchored ? undefined : graph.current?.getTargetRect(targets)
    const bounds = graph.current?.getCanvasRect()
    const x = rect?.right ?? point?.x ?? bounds?.left ?? 12
    const y = rect?.top ?? point?.y ?? bounds?.top ?? 12
    const surface = document.querySelector<HTMLElement>('[data-composer]')
    const height = Math.min(surface?.offsetHeight ?? 380, innerHeight - 24)
    const width = surface?.offsetWidth ?? 360
    let left = Math.max(12, Math.min(anchored?.left ?? x + 12, innerWidth - width - 12))
    if (rect && x + width + 24 > innerWidth && rect.left - width - 12 >= 12) left = rect.left - width - 12
    let top = Math.max(12, Math.min(anchored?.top ?? y, innerHeight - height - 12))
    const warnings = document.querySelector('.workspace-notifications')?.getBoundingClientRect()
    if (warnings && warnings.height > 0 && left < warnings.right && left + width > warnings.left && top < warnings.bottom && top + height > warnings.top) {
      if (warnings.bottom + height + 24 <= innerHeight) top = warnings.bottom + 12
      else if (warnings.left >= width + 24) left = warnings.left - width - 12
    }
    setPosition(current => current.left === left && current.top === top ? current : { left, top })
    if (reviewQueue.length && threadId) readerPosition.current = { left, top }
  }, [composer?.key, discussionTargets, docked, point, reviewQueue.length, threadId])
  useEffect(() => {
    reposition()
    let frame = 0
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(reposition) })
    const surface = document.querySelector('[data-composer]')
    if (surface) observer.observe(surface)
    const notifications = document.querySelector('.workspace-notifications')
    if (notifications) observer.observe(notifications)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true) }
  }, [reposition, panelOpen])
  useEffect(() => {
    if (!discussionTargets || !compactToolbar) return
    const surface = document.querySelector<HTMLElement>('[data-composer]')
    if (!surface) return
    let frame = 0
    const reveal = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const viewport = window.visualViewport
        graph.current?.revealTargets(discussionTargets, (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight) - surface.offsetHeight - 8)
      })
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(surface)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [discussionTargets, compactToolbar])
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (settingsOpen || tasksOpen || commandOpen || document.querySelector('dialog[open]')) return
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return
      if (navOpen && compactToolbar) { setNavOpen(false); return }
      const menu = document.querySelector<HTMLDetailsElement>('details.workspace-menu[open]')
      if (menu) { closeMenus(); menu.querySelector('summary')?.focus(); return }
      if (discussionTargets) { if (closeDiscussion() && docked) setPanelOpen(false); return }
      if (composer) { if (docked) setPanelOpen(false); closeComposer(); return }
      if (submitting) { setSubmitting(false); return }
      if (focusMode) { setFocusMode(false); return }
      if (navOpen && matchMedia('(max-width: 900px)').matches) setNavOpen(false)
    }
    function outside(event: PointerEvent) {
      if (settingsOpen || tasksOpen || commandOpen || document.querySelector('dialog[open]')) return
      if (!(event.target instanceof Element)) return
      document.querySelectorAll<HTMLDetailsElement>('details.workspace-menu[open]').forEach(menu => { if (!menu.contains(event.target as Node)) menu.open = false })
      if (!discussionTargets && composer && !docked && !event.target.closest('[data-composer], [data-keep-composer]')) setComposer(null)
    }
    window.addEventListener('keydown', keydown)
    document.addEventListener('pointerdown', outside)
    return () => { window.removeEventListener('keydown', keydown); document.removeEventListener('pointerdown', outside) }
  }, [!!composer, discussionTargets, docked, focusMode, submitting, navOpen, compactToolbar, settingsOpen, tasksOpen, commandOpen])
  useEffect(() => {
    if (!threadId || !(discussionTargets || panelOpen)) return
    if (discussionTargets && windowTab !== 'comments') { pendingThreadScroll.current = threadId; return }
    document.getElementById(`${discussionTargets ? 'discussion-thread' : 'thread'}-${threadId}`)?.scrollIntoView({ block: 'nearest' })
    pendingThreadScroll.current = null
  }, [threadId, discussionTargets, panelOpen, tab])
  useEffect(() => {
    if (windowTab !== 'comments' || !threadId || pendingThreadScroll.current !== threadId || !discussionTargets) return
    document.getElementById(`discussion-thread-${threadId}`)?.scrollIntoView({ block: 'nearest' })
    pendingThreadScroll.current = null
  }, [windowTab, threadId, discussionTargets])
  useEffect(() => {
    if (!SESSION_ID && new URLSearchParams(window.location.search).get('review') === 'task-pipeline') void openTaskPipeline(true)
    return () => { importSequence.current++; exampleController.current?.abort() }
  }, [])

  const replaceReview = useCallback((next: ReviewDocument) => {
    const complete = taskBaseline?.id === next.id ? { ...next, baseline: taskBaseline } : next
    if (SESSION_ID) session.enqueue(latestReview.current, complete)
    latestReview.current = complete; setReview(complete)
  }, [session.enqueue, taskBaseline])

  async function startSession() {
    setSessionAction(true)
    try {
      const purpose = taskPurpose.trim()
      if (!purpose) throw new Error('请填写本次独立审查的目的。')
      const next = await session.create({ ...latestReview.current, comments: [] }, {
        scope: { purpose, ...(taskContext.trim() ? { context: taskContext.trim() } : {}) },
        cleanupPolicy: taskAutoArchive ? 'archive-on-approval' : 'manual',
      })
      const url = new URL(window.location.href)
      url.search = ''; url.searchParams.set('session', next.id)
      window.location.assign(url)
    } catch (error) { setTaskError(error instanceof Error ? error.message : '评审任务创建失败') }
    finally { setSessionAction(false) }
  }
  async function refreshTasks(context = taskContext.trim()) {
    setTaskBusy(true); setTaskError('')
    try { setTasks(await listSessions(context || undefined, setTaskError)) }
    catch (error) { setTaskError(error instanceof Error ? error.message : '评审任务读取失败') }
    finally { setTaskBusy(false) }
  }
  function openTasks() {
    if (!canNavigateReview()) return
    closeMenus(); closeComposer(false)
    const context = session.session?.scope?.context ?? ''
    setTaskContext(context); setTaskPurpose(''); setTaskAutoArchive(false); setDeletingTask(null); setTaskFilter('all'); setTasksOpen(true)
    void refreshTasks(context)
  }
  function taskHasLocalWork(id: string) {
    if (id === SESSION_ID && (draftsRef.current.length || session.pendingRecovery || session.busy)) return true
    const storedDrafts = localStorage.getItem(`logic-margin:session:${id}:drafts`)
    return !!localStorage.getItem(`logic-margin:session:${id}:pending`) || !!(storedDrafts && parseDrafts(JSON.parse(storedDrafts)).length)
  }
  async function downloadTask(task: SessionSummary) {
    const full = await sessionRequest(`/${encodeURIComponent(task.id)}${task.archivedAt ? '/archive' : ''}`)
    if (!full) throw new Error('服务未返回完整评审任务。')
    download(JSON.stringify(full, null, 2), `logic-margin-session-${full.id}.json`)
    return full
  }
  async function cleanTask(task: SessionSummary, mode: 'archive' | 'delete') {
    setTaskBusy(true); setTaskError('')
    try {
      if (taskHasLocalWork(task.id)) throw new Error('此任务仍有本机草稿或未同步意见。请先打开任务，保存意见或导出并移除草稿后再清理。')
      const full = await downloadTask(task)
      if (full.version !== task.version) throw new Error('评审任务已有更新，请刷新列表并核对后再清理。')
      await cleanupSession(task.id, task.version, mode)
      if (task.id === SESSION_ID) session.stop(mode === 'archive' ? 'archived' : 'deleted')
      setDeletingTask(null)
      setTasks(await listSessions(taskContext.trim() || undefined, setTaskError))
    } catch (error) { setTaskError(error instanceof Error ? error.message : '清理失败，原数据已保留。') }
    finally { setTaskBusy(false) }
  }
  async function restoreTask(task: SessionSummary) {
    setTaskBusy(true); setTaskError('')
    try {
      const restored = await sessionRequest(`/${encodeURIComponent(task.id)}/restore`, { expectedVersion: task.version })
      if (!restored) throw new Error('服务未返回恢复结果。')
      window.location.assign(`/?session=${encodeURIComponent(restored.id)}`)
    } catch (error) { setTaskError(error instanceof Error ? error.message : '恢复失败，归档仍保留。') }
    finally { setTaskBusy(false) }
  }
  async function backupAndRecoverSession() {
    if (!session.pendingRecovery || !canNavigateReview()) return
    download(session.pendingRecovery, 'logic-margin-unsent.json')
    try { await session.recoverRemote(); setNotice(''); closeComposer(false) }
    catch (error) { setNotice(error instanceof Error ? error.message : '恢复会话失败，未同步意见仍保留。') }
  }
  async function backupFullSession() {
    try {
      const full = await sessionRequest(`/${encodeURIComponent(SESSION_ID!)}`)
      if (!full) throw new Error('服务未返回完整会话')
      download(JSON.stringify(full, null, 2), `logic-margin-session-${full.id}.json`)
    } catch (error) { setNotice(error instanceof Error ? error.message : '完整会话备份失败') }
  }
  async function downloadRecord(id: string) {
    try {
      const record = await recordRequest(SESSION_ID!, id)
      download(JSON.stringify(record, null, 2), `${filename(record.review.id)}-${record.id}.json`)
    } catch (error) { setNotice(error instanceof Error ? error.message : '评审记录读取失败') }
  }
  async function exportReview() {
    closeMenus()
    try {
      const baseline = SESSION_ID && session.session?.baseline ? await session.loadBaseline() : review.baseline
      const complete = baseline ? { ...review, baseline } : review
      download(serializeReview(complete), `${filename(`${review.id}-${review.revision}`)}.logic-margin.json`)
    } catch (error) { setNotice(error instanceof Error ? error.message : '导出评审失败，请重试') }
  }
  function remember(draft: CommentDraft) {
    try { const next = withDraft(draftsRef.current, draft); draftsRef.current = next; setDrafts(next) }
    catch (error) { setNotice(error instanceof Error ? error.message : '草稿无法保存，请导出后再离开。') }
  }
  const closeComposer = useCallback((restore = true) => {
    setComposer(null)
    if (restore && matchMedia('(min-width: 901px) and (pointer: fine)').matches) setTimeout(() => origin.current?.focus({ preventScroll: true }), 0)
  }, [])
  const closeDiscussion = useCallback((restore = true) => {
    if (!canNavigateReview()) return false
    resetReviewNavigation(); setDiscussionTargets(null); setDocked(false); closeComposer(false)
    if (restore) requestAnimationFrame(() => {
      const target = discussionOrigin.current?.isConnected ? discussionOrigin.current : document.querySelector<HTMLElement>('.inspector.is-open .inspector-tabs button[aria-pressed="true"]') ?? document.querySelector<HTMLElement>('.panel-toggle')
      target?.focus({ preventScroll: true })
    })
    return true
  }, [closeComposer, resetReviewNavigation, canNavigateReview])
  function switchScene(id: string) {
    if (!canNavigateReview()) return
    resetReviewNavigation()
    setSceneId(id); setSelection([]); setDiscussionTargets(windowDocked ? [] : null); closeComposer(false)
    if (windowDocked) { setThreadId(null); setContinuous(false); setPoint(undefined) }
    if (matchMedia('(max-width: 900px)').matches) setNavOpen(false)
  }
  function openPanel(nextTab: typeof tab) {
    if (!canNavigateReview()) return
    if (discussionTargets) closeDiscussion(false)
    setFocusMode(false); setPanelOpen(true); setTab(nextTab); setDocked(false)
    if (nextTab === 'detail') {
      setThreadId(null); setDocked(false)
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.inspector-body')?.scrollTo({ top: 0 }))
    }
  }
  function toggleFocus() {
    closeMenus()
    if (!focusMode && docked) setDocked(false)
    setFocusMode(current => !current)
  }
  function toggleNavigation() {
    setNavOpen(current => focusMode || !current)
    setFocusMode(false)
  }
  function toggleInspector() {
    if (!canNavigateReview()) return
    if (panelOpen && !focusMode) {
      setPanelOpen(false)
      if (docked) closeDiscussion(false)
    } else openPanel(tab)
  }
  function showInspection(nextTab: InspectionTab | 'detail') {
    const targets = windowTargets?.length ? windowTargets : selection
    if (!targets.length) {
      if (nextTab === 'code') return false
      openPanel(nextTab); return
    }
    const inspectionTab = nextTab === 'detail' ? 'comments' : nextTab
    if (windowTargets?.length) {
      setWindowTab(inspectionTab)
      if (docked) { setFocusMode(false); setPanelOpen(true) }
    } else openInspection(targets, undefined, inspectionTab)
  }
  function codeShortcut(action: 'nextDifference' | 'previousDifference' | 'toggleFullCode' | 'toggleCodeLayout') {
    if (windowTab !== 'code' || !windowTargets || docked && (!panelOpen || focusMode)) return false
    const panel = document.querySelector<HTMLElement>('[data-composer][data-state="open"][data-tab="code"] .inspection-code:not([hidden])')
    if (!panel || panel.closest('[inert], [hidden], [aria-hidden="true"]')) return false
    const bounds = panel.getBoundingClientRect()
    const visible = [...panel.querySelectorAll<HTMLElement>('.code-editor')].filter(editor => {
      const rect = (editor.querySelector(':scope > .code-editor-host') ?? editor).getBoundingClientRect()
      return editor.checkVisibility() && rect.width > 0 && rect.height > 0 && rect.bottom > Math.max(0, bounds.top) && rect.top < Math.min(innerHeight, bounds.bottom)
        && rect.right > Math.max(0, bounds.left) && rect.left < Math.min(innerWidth, bounds.right)
    })
    const focused = document.activeElement?.closest<HTMLElement>('.code-editor')
    const editor = focused && visible.includes(focused) ? focused : visible[0]
    return editor ? !editor.dispatchEvent(new CustomEvent('logic-margin:code-shortcut', { cancelable: true, detail: action })) : false
  }
  async function switchRound(round: number) {
    if (round === activeRound && !viewBaseline) return
    if (!canNavigateReview()) return
    try {
      const document = !session.session || round === session.session.round ? review : await session.loadSnapshot(round)
      if (!canNavigateReview()) return
      resetReviewNavigation()
      const keepThread = panelOpen && tab === 'detail' && selectedComments.some(comment => comment.id === threadId)
      const targets = keepThread || viewBaseline || comparingBaseline ? selection.filter(target => targetExists(document, target)) : []
      if (keepThread && !targets.length) { setTab('comments'); setFilter('all') }
      setViewRound(round); setViewBaseline(false); setSelection(targets); closeComposer(false); setContinuous(false); setSubmitting(false)
    } catch (error) { setNotice({ source: '读取历史流程失败：{error}', error: error instanceof Error ? error.message : '请重试' }) }
  }
  async function showBaseline(targets = selection) {
    if (!canNavigateReview()) return
    try {
      const document = taskBaseline ?? await session.loadBaseline()
      if (!canNavigateReview()) return
      resetReviewNavigation()
      const id = targets.map(target => targetSceneId(document, target)).find(Boolean) ?? (document.scenes.some(item => item.id === scene.id) ? scene.id : document.scenes[0].id)
      setSceneId(id); setViewBaseline(true); setComparisonSource('baseline'); setViewRound(null)
      setSelection(targets.filter(target => targetExists(document, target) && targetSceneId(document, target) === id))
      setDiscussionTargets(null); closeComposer(false); setContinuous(false); setSubmitting(false)
    } catch (error) { setComparisonError(error instanceof Error ? error.message : '基线读取失败') }
  }
  function changeComparison(source: 'baseline' | 'previous') {
    if (!canNavigateReview()) return
    setComparisonSource(source); setViewBaseline(false); setViewRound(null)
    setSelection(current => current.filter(target => targetExists(review, target)))
  }
  const showTargets = useCallback(async (targets: Target[], round = activeRound) => {
    if (!canNavigateReview()) return
    try {
      const document = session.session && round !== session.session.round ? await session.loadSnapshot(round) : review
      if (!canNavigateReview()) return
      if (session.session) setViewRound(round)
      setViewBaseline(false)
      const id = targets.map(target => targetSceneId(document, target)).find(Boolean) ?? document.scenes[0].id
      setSceneId(id)
      setSelection(targets.filter(target => (target.kind === 'node' || target.kind === 'edge') && targetExists(document, target) && targetSceneId(document, target) === id))
      requestAnimationFrame(() => graph.current?.focusTargets(targets))
    } catch (error) { setNotice({ source: '定位历史流程失败：{error}', error: error instanceof Error ? error.message : '请重试' }) }
  }, [review, session.session, session.loadSnapshot, activeRound, canNavigateReview])
  const openInspection = useCallback((targets: Target[], at?: { x: number; y: number }, tab: InspectionTab = 'comments', forceDock?: boolean, keepFlow = false) => {
    if (!canNavigateReview()) return
    resetReviewNavigation()
    discussionOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setComposer(null); setDiscussionTargets(targets); setWindowTab(tab); setPoint(at); setThreadId(null)
    setSelection(targets)
    if (!keepFlow) stopFlow()
    const shouldDock = forceDock ?? (docked || !at)
    if (shouldDock) { setDocked(true); setFocusMode(false); setPanelOpen(true) }
  }, [docked, stopFlow, resetReviewNavigation, canNavigateReview])

  // Unified right drawer opens directly on single-click of a node on desktop (outside focus mode).
  const handleNodeActivate = useCallback((target: Target) => {
    if (compactToolbar || focusMode || mode !== 'pan') return
    if (!canNavigateReview()) return
    const nextTab = windowTargetsRef.current ? windowTab : 'comments'
    openInspection([target], undefined, nextTab, true, true)
  }, [compactToolbar, focusMode, mode, canNavigateReview, windowTab, openInspection])

  const openComposer = useCallback((targets: Target[], at?: { x: number; y: number }, replyTo?: string, inDiscussion = false) => {
    if (historical) { setStatus('历史流程只读，请回到当前版本继续讨论。'); return }
    if (!inDiscussion && !canNavigateReview()) return
    try {
      const basis = replyTo ? review.comments.find(comment => comment.id === replyTo)?.basis : viewBaseline || baselinePlanning ? 'baseline' : undefined
      const draftReview = taskBaseline ? { ...review, baseline: taskBaseline } : review
      const key = draftKey(draftReview, targets, replyTo, basis)
      const existing = draftsRef.current.find(item => item.key === key)
      const draft = existing ?? makeDraft(draftReview, targets, '', replyTo, basis)
      origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (!inDiscussion) {
        resetReviewNavigation(); setThreadId(replyTo ?? null)
        if (replyTo) {
          const queue = visibleComments.toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).map(comment => comment.id)
          setReviewQueue(queue.includes(replyTo) ? queue : [replyTo]); navigationRound.current = session.session?.round ?? 1
        }
        discussionOrigin.current = origin.current; setDiscussionTargets(targets); setPoint(at)
      }
      stopFlow(); setComposer(draft); setWindowTab('comments')
      if (replyTo && !inDiscussion) setDocked(true)
      if (docked || replyTo && !inDiscussion) { setFocusMode(false); setPanelOpen(true); setTab('comments') }
      setStatus('')
    } catch (error) { setNotice(error instanceof Error ? error.message : '无法打开编辑器') }
  }, [review, historical, stopFlow, viewBaseline, baselinePlanning, taskBaseline, docked, resetReviewNavigation, visibleComments, session.session?.round, canNavigateReview])

  const openDiscussionComposer = useCallback((targets: Target[], at?: { x: number; y: number }, replyTo?: string) => {
    openComposer(targets, at, replyTo, true)
    if (replyTo) setThreadId(replyTo)
  }, [openComposer])

  // Cite a code range or line directly into the current node's margin comment draft.
  const citeCodeInComment = useCallback((citation: string) => {
    if (historical || sessionBlocked || !windowTargets?.length) return
    try {
      const basis = viewBaseline || baselinePlanning ? 'baseline' : undefined
      const draftReview = taskBaseline ? { ...review, baseline: taskBaseline } : review
      const key = draftKey(draftReview, windowTargets, composer?.replyTo, basis)
      const existing = composer?.key === key ? composer : draftsRef.current.find(item => item.key === key)
      const baseBody = existing?.body ?? ''
      const nextBody = baseBody ? `${baseBody}${baseBody.endsWith('\n') || baseBody.endsWith(' ') ? '' : ' '}${citation} ` : `${citation} `
      const nextDraft = existing
        ? { ...existing, body: nextBody, updatedAt: new Date().toISOString() }
        : makeDraft(draftReview, windowTargets, nextBody, undefined, basis)
      setComposer(nextDraft)
      remember(nextDraft)
      setWindowTab('comments')
      setStatus('已插入代码引用。')
    } catch (error) { setNotice(error instanceof Error ? error.message : '无法打开编辑器') }
  }, [historical, sessionBlocked, windowTargets, viewBaseline, baselinePlanning, taskBaseline, review, composer])

  const visitReviewItem = useCallback(async (id: string, { targets: requestedTargets, followOrigin = true, keepTab = true }: {
    targets?: Target[]; followOrigin?: boolean; keepTab?: boolean
  } = {}) => {
    if (!canNavigateReview()) return
    const comment = latestReview.current.comments.find(item => item.id === id)
    if (!comment) return
    const sequence = ++navigationSequence.current
    setNavigationBusy(true)
    try {
      const baselineOrigin = comment.basis === 'baseline' && (followOrigin || viewBaseline)
      const targets = requestedTargets ?? comment.targets
      let round = followOrigin ? navigationRound.current ?? session.session?.round ?? 1 : activeRound
      let targetReview = baselineOrigin ? taskBaseline ?? await session.loadBaseline()
        : !followOrigin ? displayReview : session.session && round !== session.session.round ? await session.loadSnapshot(round) : latestReview.current
      if (!baselineOrigin && !targets.some(target => targetExists(targetReview, target))) {
        const original = session.session?.commentOrigins.find(item => item.commentId === id)
        if (original) { targetReview = await session.loadSnapshot(original.round); round = original.round }
      }
      if (sequence !== navigationSequence.current) return
      if (!canNavigateReview()) return
      if (keepTab && !docked && discussionTargets && !readerPosition.current) readerPosition.current = { ...position }
      stopFlow()
      setViewBaseline(baselineOrigin)
      setViewRound(!baselineOrigin && session.session && round !== session.session.round ? round : null)
      if (baselineOrigin) setComparisonSource('baseline')
      const targetScene = targets.map(item => targetSceneId(targetReview, item)).find(Boolean)
        ?? (targetReview.scenes.some(item => item.id === scene.id) ? scene.id : targetReview.scenes[0].id)
      setSceneId(targetScene)
      setSelection(targets.filter(item => (item.kind === 'node' || item.kind === 'edge') && targetExists(targetReview, item) && targetSceneId(targetReview, item) === targetScene))
      setDiscussionTargets(targets); setThreadId(id)
      if (!keepTab) setWindowTab('comments')
      const readonly = !!session.session && round !== session.session.round
      const source = latestReview.current
      const matchingDrafts = readonly ? [] : draftsRef.current.filter(draft => draft.documentId === source.id && draft.revision === source.revision && draft.fingerprint === source.snapshot.fingerprint && draft.body.length)
      const sameTargets = targets.map(keyOf).sort().join('|')
      const restored = matchingDrafts.find(draft => draft.replyTo === id)
        ?? matchingDrafts.find(draft => !draft.replyTo && draft.basis === comment.basis && draft.targets.map(keyOf).sort().join('|') === sameTargets)
      setComposer(restored ?? null)
      if (docked) { setFocusMode(false); setPanelOpen(true) }
      requestAnimationFrame(() => {
        if (sequence === navigationSequence.current && followOrigin) graph.current?.focusTargets(targets)
      })
    } catch (error) {
      if (sequence === navigationSequence.current) setNotice({ source: '定位评审意见失败：{error}', error: error instanceof Error ? error.message : '请重试' })
    } finally {
      if (sequence === navigationSequence.current) setNavigationBusy(false)
    }
  }, [canNavigateReview, viewBaseline, taskBaseline, session.loadBaseline, session.loadSnapshot, session.session, displayReview, activeRound, docked, discussionTargets, position, scene.id, stopFlow])
  const openThread = useCallback((id: string, at?: { x: number; y: number }, target?: Target | Target[], followOrigin = true) => {
    if (!canNavigateReview()) return
    const candidates = followOrigin ? visibleComments : displayReview.comments
    const queue = candidates.toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).map(comment => comment.id)
    resetReviewNavigation(); setReviewQueue(queue.includes(id) ? queue : [id])
    navigationRound.current = followOrigin ? session.session?.round ?? 1 : activeRound
    discussionOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setPoint(at)
    if (!at) { setDocked(true); setPanelOpen(true); setFocusMode(false) }
    void visitReviewItem(id, { targets: target ? Array.isArray(target) ? target : [target] : undefined, followOrigin, keepTab: false })
  }, [canNavigateReview, visibleComments, displayReview.comments, resetReviewNavigation, visitReviewItem, activeRound, session.session?.round])
  const openCanvasThread = useCallback((id: string, at?: { x: number; y: number }, target?: Target) => openThread(id, at, target, false), [openThread])
  function navigateReviewItem(direction: -1 | 1) {
    if (!threadId || !discussionTargets || navigationBusy || docked && (!panelOpen || focusMode)) return false
    const index = reviewQueue.indexOf(threadId)
    const next = index >= 0 ? reviewQueue[index + direction] : undefined
    if (!next) return false
    void visitReviewItem(next)
  }
  function startReview() {
    const candidates = unresolved.length ? unresolved : review.comments
    if (!candidates.length || !canNavigateReview()) return
    const ordered = candidates.toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    resetReviewNavigation(); setReviewQueue(ordered.map(item => item.id))
    navigationRound.current = session.session?.round ?? 1
    setSubmitting(false); setContinuous(!reviewBlocked && unresolved.length > 0); setDocked(true); setPanelOpen(true); setFocusMode(false); setPoint(undefined)
    void visitReviewItem(ordered[0].id, { keepTab: false })
  }
  function saveComposer(): string | null {
    if (historical || sessionBlocked) return '请回到当前版本并等待同步完成后保存'
    if (!composer) return '请先选择批注位置'
    try {
      if (composer.key !== draftKey(completeReview, composer.targets, composer.replyTo, composer.basis)) throw new Error('这是旧版本草稿，请回到草稿列表导出后核对新版。')
      const next = composer.replyTo ? addReply(completeReview, composer.replyTo, composer.body) : addComment(completeReview, composer.targets, composer.body, composer.basis)
      replaceReview(next); remember({ ...composer, body: '' }); setThreadId(composer.replyTo ?? next.comments.at(-1)!.id)
      if (docked) { setTab('comments'); setFilter('all') }
      closeComposer(); setStatus(composer.replyTo ? '回复已保存。' : '批注已保存。')
      return null
    } catch (error) { return error instanceof Error ? error.message : '批注保存失败' }
  }
  function editDiscussion(commentId: string, body: string, from: string, replyId?: string): string | null {
    if (historical || sessionBlocked) return '请回到当前版本并等待同步完成后保存'
    if (replyId ? !editableDiscussion.replies.some(reply => reply.commentId === commentId && reply.replyId === replyId)
      : !editableDiscussion.comments.includes(commentId)) return '只能修改本轮尚未提交的讨论内容'
    try {
      replaceReview(updateDiscussion(latestReview.current, commentId, body, from, replyId))
      setStatus('讨论修改已保存。')
      return null
    } catch (error) { return error instanceof Error ? error.message : '批注保存失败' }
  }
  function deleteDiscussion(commentId: string, replyId?: string): string | null {
    if (historical || sessionBlocked) return '请回到当前版本并等待同步完成后保存'
    if (replyId ? !editableDiscussion.replies.some(reply => reply.commentId === commentId && reply.replyId === replyId)
      : !editableDiscussion.comments.includes(commentId)) return '只能撤回本轮尚未提交的讨论内容'
    try {
      replaceReview(removeDiscussion(latestReview.current, commentId, replyId))
      if (!replyId && threadId === commentId) setThreadId(null)
      setStatus('讨论已撤回。')
      return null
    } catch (error) { return error instanceof Error ? error.message : '讨论撤回失败' }
  }
  function applyImport(payload: unknown) {
    if (Array.isArray(payload)) {
      setHistory(parseRecordHistory([...historyRef.current, ...parseRecordHistory(payload)]))
      setStatus('固定版本记录已恢复到本地历史。'); return false
    }
    if (payload && typeof payload === 'object' && 'kind' in payload) {
      const record = parseReviewRecord(payload)
      setHistory(parseRecordHistory([...historyRef.current, record]))
      setStatus('固定版本记录已导入历史，当前流程保持原版本。'); return false
    }
    const incoming = parseReview(payload)
    if (!canNavigateReview()) return false
    let previous: ReviewDocument | undefined = latestReview.current.id === incoming.id ? latestReview.current : undefined
    if (!previous) {
      const saved = localStorage.getItem(STORAGE_PREFIX + incoming.id)
      if (saved) previous = parseReview(JSON.parse(saved))
    }
    const next = previous ? rebaseReview(previous, incoming) : incoming
    if (next.id !== latestReview.current.id) setFilter(null)
    setChanges(previous ? getChanges(previous, incoming) : EMPTY_CHANGES)
    replaceReview(next); setViewBaseline(false); setComparisonSource('baseline'); switchScene(next.scenes[0].id); setThreadId(null); setSubmitting(false); setContinuous(false); setNotice('')
    setStatus('评审已导入，原批注与各版本草稿均保留。')
    return true
  }
  function updateExampleLink(enabled: boolean) {
    const url = new URL(window.location.href)
    if (enabled) url.searchParams.set('review', 'task-pipeline')
    else if (url.searchParams.get('review') === 'task-pipeline') url.searchParams.delete('review')
    window.history.replaceState(null, '', url)
  }
  async function importFile(file: File) {
    const sequence = ++importSequence.current
    exampleController.current?.abort()
    setLoadingTaskPipeline(false)
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('评审文件不能超过 10 MB')
      const text = await file.text()
      if (sequence === importSequence.current && applyImport(JSON.parse(text))) updateExampleLink(false)
    } catch (error) {
      if (sequence === importSequence.current) setNotice({ source: '导入失败：{error}。当前评审已保留。', error: error instanceof Error ? error.message : '文件无法读取' })
    }
  }
  async function openTaskPipeline(restoreSaved = false) {
    const sequence = ++importSequence.current
    exampleController.current?.abort()
    const controller = new AbortController()
    exampleController.current = controller
    setLoadingTaskPipeline(true)
    try {
      if (restoreSaved) {
        const saved = localStorage.getItem(STORAGE_PREFIX + 'demo-task-pipeline-v1')
        if (saved) {
          const incoming = parseReview(JSON.parse(saved))
          if (incoming.id !== 'demo-task-pipeline-v1') throw new Error('本机任务流水线记录的评审 ID 不匹配，原记录未覆盖')
          applyImport(incoming); updateExampleLink(true); setStatus(''); return
        }
      }
      const response = await fetch(TASK_PIPELINE_PATH, { signal: controller.signal })
      if (!response.ok) throw new Error(`评审包读取失败（HTTP ${response.status}）`)
      const file = await response.blob()
      if (file.size > 10 * 1024 * 1024) throw new Error('评审文件不能超过 10 MB')
      const text = await file.text()
      if (sequence === importSequence.current) {
        const incoming = parseReview(JSON.parse(text))
        if (incoming.id !== 'demo-task-pipeline-v1') throw new Error('此文件不是任务流水线评审包')
        applyImport(incoming); updateExampleLink(true)
        if (restoreSaved) setStatus('')
      }
    } catch (error) {
      if (sequence === importSequence.current && !controller.signal.aborted) setNotice({ source: '打开任务流水线失败：{error}。当前评审已保留。', error: error instanceof Error ? error.message : '评审包无法读取' })
    } finally {
      if (sequence === importSequence.current) setLoadingTaskPipeline(false)
    }
  }
  const reviewNext = useCallback((id: string, resolved: boolean) => {
    try {
      if (reviewBlocked) throw new Error(historical ? '历史流程只读，请回到当前版本复核。' : publicationPending ? '新版尚未发布，请等待代理发布后复核。' : '请等待会话同步完成后复核，避免确认尚未看到的回复。')
      if (!canNavigateReview()) return
      const previous = latestReview.current.comments.find(comment => comment.id === id)
      const next = setCommentStatus(latestReview.current, id, resolved ? 'resolved' : 'open')
      replaceReview(next)
      if (!continuous || previous?.status === 'resolved') return
      const index = reviewQueue.indexOf(id)
      if (index < 0) return
      const following = reviewQueue.slice(index + 1).find(item => next.comments.some(comment => comment.id === item && comment.status !== 'resolved'))
      if (following) void visitReviewItem(following)
      else { setContinuous(false); setStatus(next.comments.some(comment => comment.status !== 'resolved') ? '本轮意见已逐条复核，仍需处理的意见已保留。' : '本轮意见已逐条复核，可单独确认整轮通过。') }
    } catch (error) { setNotice(error instanceof Error ? error.message : '复核状态保存失败') }
  }, [reviewBlocked, historical, publicationPending, replaceReview, continuous, reviewQueue, visitReviewItem, canNavigateReview])
  function archiveHistory() {
    const payload = JSON.stringify(history, null, 2)
    if (new TextEncoder().encode(payload).byteLength > 10 * 1024 * 1024) {
      setNotice('归档超过 10 MB，请逐份下载固定记录；本机历史已保留。'); return
    }
    download(payload, 'logic-margin-record-history.json'); setHistory([])
  }
  async function generateFeedback(saveDrafts: boolean) {
    if (historical || !canNavigateReview()) return
    setSessionAction(true)
    try {
      let next = completeReview
      if (saveDrafts) for (const draft of currentDrafts) {
        if (draft.key !== draftKey(next, draft.targets, draft.replyTo, draft.basis)) throw new Error('流程已更新，旧版本草稿已保留，请先核对新版。')
        if (!validDrafts.some(item => item.key === draft.key)) throw new Error('有草稿的目标已移除，请先到草稿列表核对或导出。')
        if (draft.replyTo && next.comments.find(comment => comment.id === draft.replyTo)?.status !== 'open') throw new Error('有回复属于待复核或已解决意见，请先保存回复并复核，再提交本轮。')
        next = draft.replyTo ? addReply(next, draft.replyTo, draft.body) : addComment(next, draft.targets, draft.body, draft.basis)
      }
      const comments = session.session ? currentPendingFeedback(next, session.session) : pendingFeedback(next, history)
      if (!comments.length) throw new Error('没有新的待处理意见；待复核意见请先确认处理结果。')
      const clearSubmittedDrafts = () => {
        if (!saveDrafts) return
        let remaining = draftsRef.current
        for (const draft of currentDrafts) {
          if (remaining.some(item => item.key === draft.key && item.body === draft.body && item.updatedAt === draft.updatedAt)) remaining = withDraft(remaining, { ...draft, body: '' })
        }
        draftsRef.current = remaining; setDrafts(remaining); closeComposer(false)
      }
      if (SESSION_ID) {
        if (next !== latestReview.current) replaceReview(next)
        clearSubmittedDrafts()
        await session.finish('feedback')
      } else {
        const record = createFeedbackPackage({ ...next, comments })
        const records = parseRecordHistory([...history, record])
        replaceReview(next); setHistory(records)
        clearSubmittedDrafts()
        download(JSON.stringify(record, null, 2), `${filename(review.id)}-${record.id}.feedback.json`)
      }
      setSubmitting(false); setStatus(SESSION_ID ? '本轮已提交，等待代理接收。可在评审信息中查看会话状态。' : '意见包已生成，待交给代理。文件包含本轮意见与固定流程快照。')
    } catch (error) { setNotice(error instanceof Error ? error.message : '意见包生成失败') }
    finally { setSessionAction(false) }
  }
  async function approve() {
    if (reviewBlocked || !canNavigateReview()) return
    setSessionAction(true)
    try {
      if (SESSION_ID) await session.finish('approval')
      else {
        const record = createApprovalRecord(review)
        setHistory(parseRecordHistory([...history, record]))
        download(JSON.stringify(record, null, 2), `${filename(review.id)}-${record.id}.approval.json`)
      }
      setSubmitting(false); setStatus('已记录整轮通过。此记录仅对应当前流程快照。')
    } catch (error) { setNotice(error instanceof Error ? error.message : '通过记录生成失败') }
    finally { setSessionAction(false) }
  }
  function reviewRound() {
    if (historical || approved || sessionBlocked || sessionAction || (!hasFeedback && !unresolved.length && !canApprove)) return false
    if (!canNavigateReview()) return false
    closeComposer(false)
    if (!hasFeedback && unresolved.length) startReview()
    else setSubmitting(true)
  }

  useShortcuts(settingsOpen || tasksOpen || commandOpen || submitting ? {} : {
    taskManager: openTasks,
    ...(!SESSION_ID || session.ready && session.availability === 'active' ? {
      settings: () => changeSettingsOpen(true),
      commandPalette: () => { closeMenus(); setCommandOpen(true) },
      toggleNavigation,
      toggleInspector,
      previousScene: () => {
        const previous = displayReview.scenes[displayReview.scenes.findIndex(item => item.id === scene.id) - 1]
        if (!previous) return false
        switchScene(previous.id)
      },
      nextScene: () => {
        const next = displayReview.scenes[displayReview.scenes.findIndex(item => item.id === scene.id) + 1]
        if (!next) return false
        switchScene(next.id)
      },
      panMode: () => setMode('pan'),
      selectMode: () => setMode('select'),
      fitGraph: () => graph.current?.fitGraph(),
      readingView: () => graph.current?.readingView(),
      locateEntry: () => graph.current?.focusEntry(),
      zoomIn: () => graph.current?.zoomIn(),
      zoomOut: () => graph.current?.zoomOut(),
      focusCanvas: toggleFocus,
      locateSelection: () => {
        if (!selection.length) return false
        graph.current?.focusTargets(selection)
      },
      addComment: () => {
        if (historical || sessionBlocked) return false
        openComposer(windowTargets?.length ? windowTargets : selection.length ? selection : [{ kind: 'scene', id: scene.id }])
      },
      showDiscussion: () => showInspection('comments'),
      showDetails: () => showInspection('detail'),
      showCode: () => showInspection('code'),
      startReview,
      previousReviewItem: () => navigateReviewItem(-1),
      nextReviewItem: () => navigateReviewItem(1),
      toggleCodeLayout: () => {
        if (!codeShortcut('toggleCodeLayout')) return false
        changeCodeSplit(!codeSplit)
      },
      nextDifference: () => codeShortcut('nextDifference'),
      previousDifference: () => codeShortcut('previousDifference'),
      toggleFullCode: () => codeShortcut('toggleFullCode'),
      reviewRound,
    } : {}),
  })

  const filteredTasks = useMemo(() => tasks.filter(task => {
    if (taskFilter === 'active') return !task.archivedAt && task.phase !== 'approved'
    if (taskFilter === 'approved') return !task.archivedAt && task.phase === 'approved'
    if (taskFilter === 'archived') return !!task.archivedAt
    return true
  }), [tasks, taskFilter])

  const taskManager = <dialog ref={tasksDialog} className="task-manager" aria-labelledby="task-manager-title" onCancel={event => { event.preventDefault(); setTasksOpen(false) }}>
    <header className="task-manager-heading"><h2 id="task-manager-title">{t('评审任务')}</h2><button className="button subtle icon-button" aria-label={t('关闭评审任务')} onClick={() => setTasksOpen(false)}><X size={16} /></button></header>
    <p className="muted">{t('每个任务独立保存目的、批注和轮次。更换审查目的时，请建立新任务。')}</p>
    {taskError && <p className="task-error" role="alert">{translateError(taskError, locale)}</p>}
    {session.session && <section className="detail-section current-task-card"><h3>{t('当前任务')}</h3><p>{session.session.scope?.purpose ?? t('旧任务未单独记录审查目的')}</p>{session.session.scope?.context && <p className="muted">{t('关联会话：{context}', { context: session.session.scope.context })}</p>}<p className="muted">{session.session.cleanupPolicy === 'archive-on-approval' ? t('Agent 收到最终通过结果后自动归档') : t('完成后手动清理')}</p></section>}
    <details className="new-task" open={!SESSION_ID}><summary>{t('基于当前流程建立任务')}</summary><form className="task-form" onSubmit={event => { event.preventDefault(); void startSession() }}>
      <label htmlFor="task-purpose">{t('审查目的')}</label><textarea id="task-purpose" required maxLength={10000} rows={2} value={taskPurpose} onChange={event => setTaskPurpose(event.target.value)} placeholder={t('例如：只核对票券扣除时机与失败分支')} />
      <label htmlFor="task-context">{t('关联会话（可选）')}</label><input id="task-context" maxLength={1000} value={taskContext} onChange={event => setTaskContext(event.target.value)} placeholder={t('同一段 Agent 对话或工作事项')} />
      <label className="task-check"><input type="checkbox" checked={taskAutoArchive} onChange={event => setTaskAutoArchive(event.target.checked)} />{t('Agent 收到最终通过结果后自动归档')}</label>
      <p className="muted">{t('沿用当前流程图，批注与评审历史从空白开始。原任务和草稿保留。')}</p>
      <button className="button primary" type="submit" disabled={sessionAction || taskBusy || (!!SESSION_ID && session.availability !== 'active') || !taskPurpose.trim()}>{sessionAction ? t('正在建立…') : t('建立独立评审')}</button>
    </form></details>
    <section className="task-list" aria-label={t('独立评审任务列表')}>
      <div className="task-manager-heading">
        <h3>{t('相关任务')}</h3>
        <button className="button subtle" disabled={taskBusy} onClick={() => void refreshTasks()}>{taskBusy ? t('正在读取…') : t('刷新任务列表')}</button>
      </div>
      {!!tasks.length && <div className="comment-filter task-status-filter" role="group" aria-label={t('筛选批注')}>
        {([['all', '全部'], ['active', '进行中'], ['approved', '已通过'], ['archived', '已归档']] as const).map(([key, label]) => (
          <button key={key} type="button" className={taskFilter === key ? 'active' : ''} aria-pressed={taskFilter === key} onClick={() => setTaskFilter(key)}>{t(label)}</button>
        ))}
      </div>}
      {!filteredTasks.length && !taskBusy && <p className="muted">{t('尚无相关任务。')}</p>}
      {filteredTasks.map(task => <article className={`task-entry${task.id === SESSION_ID ? ' is-current' : ''}`} key={task.id} aria-label={task.scope?.purpose ?? task.title}>
        <div className="task-entry-top">
          <strong>{task.scope?.purpose ?? task.title}{task.id === SESSION_ID ? t(' · 当前任务') : ''}</strong>
          <span className={`badge task-phase-${task.archivedAt ? 'archived' : task.phase}`}>{t(task.archivedAt ? '已归档' : phaseLabels[task.phase])}</span>
        </div>
        {task.scope?.purpose && <p className="task-entry-title">{task.title}</p>}
        <div className="task-entry-stats">
          <span className="muted">{t(graphVersionLabel(task, task.round))}</span>
          {task.sceneCount !== undefined && task.nodeCount !== undefined && <span className="muted">{t('{count} 场景 · {nodes} 步骤', { count: task.sceneCount, nodes: task.nodeCount })}</span>}
          {!!task.needsReviewCount && <span className="badge warning">{t('{count} 待复核', { count: task.needsReviewCount })}</span>}
          {!!task.unresolvedCount && !task.needsReviewCount && <span className="badge">{t('{count} 待处理', { count: task.unresolvedCount })}</span>}
          {task.scope?.context && <span className="muted">{task.scope.context}</span>}
        </div>
        <div className="task-actions">{task.archivedAt ? <button className="button" disabled={taskBusy} onClick={() => void restoreTask(task)}>{t('恢复任务')}</button> : <a className="button" href={`/?session=${encodeURIComponent(task.id)}`}>{t('打开任务')}</a>}
          <details className="task-options"><summary className="button subtle">{t('更多操作')}</summary><div>
            <button className="button" disabled={taskBusy} onClick={() => { setTaskError(''); void downloadTask(task).catch(error => setTaskError(error instanceof Error ? error.message : '备份失败')) }}>{t('下载完整备份')}</button>
            {!task.archivedAt && task.phase === 'approved' && <button className="button" disabled={taskBusy} onClick={() => void cleanTask(task, 'archive')}>{t('备份并归档')}</button>}
            {(task.archivedAt || task.phase === 'approved') && <button className="button" disabled={taskBusy} onClick={() => setDeletingTask(task.id)}>{t('永久删除')}</button>}
          </div></details>
        </div>
        {deletingTask === task.id && <div className="task-delete-confirm" role="group" aria-label={t('确认删除评审任务')}><p>{t('将永久删除此任务的流程、批注和历史。会先发起完整备份下载；删除后无法从服务端恢复。')}</p><div className="task-actions"><button className="button" disabled={taskBusy} onClick={() => void cleanTask(task, 'delete')}>{t('确认永久删除')}</button><button className="button" onClick={() => setDeletingTask(null)}>{t('取消删除')}</button></div></div>}
      </article>)}
    </section>
  </dialog>

  if (SESSION_ID && session.availability !== 'active') return <main className="session-loading"><h1>{session.availability === 'archived' ? t('评审任务已归档') : t('评审任务不存在或已删除')}</h1><p>{session.availability === 'archived' ? t('活动评审已清理。可以在评审任务中下载备份或恢复归档。') : t('这个链接不会重新建立任务。请从评审任务列表打开其他任务。')}</p><button className="button" onClick={openTasks}>{t('管理评审任务')}</button>{drafts.length > 0 && <button className="button" onClick={() => download(JSON.stringify(drafts, null, 2), 'logic-margin-drafts.json')}>{t('导出本机草稿')}</button>}{session.pendingRecovery && <button className="button" onClick={() => download(session.pendingRecovery!, 'logic-margin-unsent.json')}>{t('导出未同步意见')}</button>}<a href="/">{t('打开本机评审')}</a>{taskManager}</main>
  if (SESSION_ID && !session.ready) return <main className="session-loading"><h1>LogicMargin</h1><p role={session.error ? 'alert' : 'status'}>{session.error ? translateError(session.error, locale) : t('正在恢复评审会话…')}</p>{session.error && <button className="button" onClick={session.retry}>{t('重新连接')}</button>}{session.pendingRecovery && <><button className="button" onClick={() => download(session.pendingRecovery!, 'logic-margin-unsent.json')}>{t('导出未同步意见')}</button><button className="button" disabled={session.busy} onClick={() => void backupAndRecoverSession()}>{t('备份未同步意见并恢复服务端版本')}</button></>}<a href="/">{t('打开本机评审')}</a>{taskManager}</main>

  const threadProps = {
    review: completeReview, session: session.session, snapshots: session.snapshots, changes,
    threadId, continuous, historical, reviewBlocked, sessionBlocked, viewRound: activeRound,
    setThreadId, showTargets, showBaseline, openComposer, closeComposer, reviewNext,
    editableDiscussion, editDiscussion, deleteDiscussion,
  }
  const scopeButtons = <>
    <button className="button" onClick={() => { closeMenus(); openComposer([{ kind: 'scene', id: scene.id }]) }}>{t('批注此场景')}</button>
    <button className="button" onClick={() => { closeMenus(); openComposer([{ kind: 'review', id: review.id }]) }}>{t('批注整个评审')}</button>
  </>

  return <div className={`app-shell ${focusMode ? 'is-focused' : ''}`}>
    {/* Single 52px Command Topbar */}
    <header className="topbar">
      <div className="topbar-start">
        <button className="button subtle icon-button nav-toggle" data-keep-composer {...shortcutProps('toggleNavigation', navOpen ? t('收起场景导航') : t('展开场景导航'))} aria-label={navOpen ? t('收起场景导航') : t('展开场景导航')} aria-expanded={navOpen} aria-controls="scene-navigation" onClick={toggleNavigation}>{navOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}</button>
        <span className="brand-mark" title={t('LogicMargin · 逻辑旁批')}><img src={logoUrl} alt="LogicMargin" width="24" height="24" /></span>
        <div className="topbar-breadcrumb">
          <h1 className="review-title" title={review.title}>{review.title}</h1>
          <span className="topbar-sep" aria-hidden="true">/</span>
          <h2 className="scene-title" title={`${scene.title} · ${scene.description}`}>{scene.title}</h2>
          <label className="mobile-scene-select"><select aria-label={t('场景')} value={scene.id} onChange={event => switchScene(event.target.value)}>{displayReview.scenes.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        </div>
        <details ref={infoRef} className="workspace-menu review-tools"><summary className="button subtle icon-button" aria-label={t('评审信息')} title={t('评审信息')}><Info size={16} /></summary>
          <div className="review-info-card"><h2>{t('评审说明')}</h2><p className="document-description">{review.description}</p>
            {session.session && <section className="detail-section" aria-label={t('代理评审会话')}><h3>{t('第 {round} 轮 · {phase}', { round: session.session.round, phase: t(phaseLabels[session.session.phase]) })}</h3><p>{t('审查目的：{purpose}', { purpose: session.session.scope?.purpose ?? t('旧任务未单独记录') })}</p><p>{t('批注保存到服务端，提交本轮后交给代理处理。')}</p></section>}
            <div className="document-meta"><span className="badge">{review.revision}</span>{review.snapshot.dirty && <span className="badge warning">{t('包含未提交改动')}</span>}{approved && <span className="badge">{t('本轮已通过')}</span>}</div>
            {!!(changes.added.length + changes.changed.length + changes.removed.length) && <div className="revision-banner"><strong>{t('已载入新版流程')}</strong><p>{t('新增 {added} 项，变化 {changed} 项，移除 {removed} 项。原批注已保留，请复核受影响意见。', { added: changes.added.length, changed: changes.changed.length, removed: changes.removed.length })}</p></div>}
            <h3>{t('已展示')}</h3><ul className="coverage-list">{review.coverage.included.map(item => <li key={item}>{item}</li>)}</ul>{!!review.coverage.excluded.length && <><h3>{t('尚未覆盖')}</h3><ul className="coverage-list">{review.coverage.excluded.map(item => <li key={item}>{item}</li>)}</ul></>}<p>{review.coverage.note}</p>
            <details className="technical-info"><summary>{t('技术信息')}</summary><p>{review.snapshot.repository}<br />{t('代码 {commit}', { commit: review.snapshot.commit })}<br />{t('采集于 {date}', { date: new Date(review.snapshot.capturedAt).toLocaleString(locale) })}</p><p>{t('快照指纹')} <code>{review.snapshot.fingerprint}</code></p>{session.session && <><p>{t('任务 ID')} <code>{session.session.id}</code></p>{session.session.scope?.context && <p>{t('关联会话：{context}', { context: session.session.scope.context })}</p>}</>}</details>
          </div>
        </details>
      </div>

      <div className="topbar-center">
        <button type="button" className="cmd-trigger" {...shortcutProps('commandPalette', t('打开搜索与命令面板'))} aria-label={t('打开搜索与命令面板')} onClick={() => { closeMenus(); setCommandOpen(true) }}>
          <Search size={13} aria-hidden="true" />
          <span className="cmd-trigger-text">{t('搜索节点、源码或批注')}</span>
          {bindings.commandPalette && <kbd className="keycap">{formatShortcut(bindings.commandPalette)}</kbd>}
        </button>

        {!compactToolbar && <RevisionControls session={session.session ?? undefined} viewRound={activeRound} onViewRound={round => void switchRound(round)} onOpenChanges={() => openPanel('changes')}
          baseline={hasTaskBaseline ? { showing: viewBaseline, source: comparisonSource, onSourceChange: changeComparison, onShow: () => void showBaseline() } : undefined} />}

        {!historical && reviewEntryCount > 0 && <button className="button subtle review-start" data-keep-composer
          {...shortcutProps('startReview', t('定位首条意见并打开讨论'))} aria-label={t(unresolved.length ? reviewBlocked ? '查看 {count} 条意见' : '开始复核 {count} 条意见' : '查看 {count} 条讨论', { count: reviewEntryCount })}
          disabled={navigationBusy} onClick={startReview}><ListChecks size={14} /><span className="review-start-label">{t(reviewEntryLabel)}</span>
          <span className="review-start-short">{t(unresolved.length ? reviewBlocked ? '查看' : '复核' : '讨论')}</span><span className="panel-count">{reviewEntryCount}</span></button>}
      </div>

      <div className="topbar-actions">
        <span className={`save-state ${displaySaveState.includes('失败') ? 'save-error' : ''}${session.transport === 'sse' ? ' is-live' : ''}`} title={session.transport === 'sse' ? t('实时同步中') : undefined} role="status"><Circle size={7} fill="currentColor" />{translateError(displaySaveState, locale)}</span>

        <button className={`button subtle panel-toggle ${panelOpen ? 'active' : ''}`} data-keep-composer {...shortcutProps('toggleInspector', t('评审面板'))} aria-label={review.comments.length ? t('评审面板 {count}', { count: review.comments.length }) : t('评审面板')} aria-expanded={panelOpen} aria-controls="node-inspector" onClick={toggleInspector}>
          <MessageSquare size={15} />
          <span className="panel-label">{t('评审面板')}</span>
          {review.comments.length > 0 && <span className="panel-count">{review.comments.length}</span>}
        </button>

        <AppearanceMenu
          codeSplit={codeSplit}
          onCodeSplitChange={changeCodeSplit}
          showMinimap={showMinimap}
          onShowMinimapChange={changeShowMinimap}
          showNodeCode={showNodeCode}
          onShowNodeCodeChange={changeShowNodeCode}
          onSaveServerPrefs={savePreferencesToServer}
          onLoadServerPrefs={loadPreferencesFromServer}
          open={settingsOpen}
          onOpenChange={changeSettingsOpen}
        />

        <input className="screen-reader-only" ref={inputRef} type="file" accept=".json,application/json" aria-label={t('导入评审文件')} onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = '' }} />

        <details className="workspace-menu file-menu"><summary className="button subtle">{t('文件')}<ChevronDown className="menu-chevron" size={12} aria-hidden="true" /></summary><div className="menu-content">
          {compactToolbar && <div className="mobile-menu-revisions">
            <RevisionControls session={session.session ?? undefined} viewRound={activeRound} onViewRound={round => { closeMenus(); void switchRound(round) }} onOpenChanges={() => { closeMenus(); openPanel('changes') }}
              baseline={hasTaskBaseline ? { showing: viewBaseline, source: comparisonSource, onSourceChange: changeComparison, onShow: () => { closeMenus(); void showBaseline() } } : undefined} />
          </div>}
          {!historical && scopeButtons}
          {!SESSION_ID && <button className="button" onClick={() => { closeMenus(); inputRef.current?.click() }}><Upload size={14} />{t('导入评审')}</button>}
          <button className="button" onClick={() => void exportReview()}><ArrowDownToLine size={14} />{t('导出评审')}</button>
          {!SESSION_ID && HAS_BUNDLED_PIPELINE_REVIEW && <button className="button" disabled={loadingTaskPipeline} aria-busy={loadingTaskPipeline} onClick={() => { closeMenus(); void openTaskPipeline() }}>{loadingTaskPipeline ? t('正在打开任务流水线…') : t('打开任务流水线评审')}</button>}
          {!SESSION_ID && review.id !== sampleReview.id && <button className="button" onClick={() => { closeMenus(); void importFile(new File([JSON.stringify(sampleReview)], 'sample.json')) }}>{t('打开订阅演示')}</button>}
          <button className="button" {...shortcutProps('taskManager', t('评审任务'))} onClick={openTasks}><FolderKanban size={14} />{t('评审任务')}</button>
          {SESSION_ID && <button className="button" onClick={() => { closeMenus(); void backupFullSession() }}>{t('备份完整会话')}</button>}
          {!SESSION_ID && !!history.length && <button className="button" onClick={() => { closeMenus(); archiveHistory() }}>{t('导出并归档全部历史')}</button>}
          {SESSION_ID && <a className="button" href="/">{t('返回本机评审')}</a>}
        </div></details>

        {approved ? <span className="badge approval-state" role="status">{t('本轮已通过')}</span> : !historical && <button className="button primary" {...shortcutProps('reviewRound', t(finishLabel))} disabled={sessionBlocked || sessionAction || (!hasFeedback && !unresolved.length && !canApprove)} onClick={reviewRound}>{pending.length ? t('{label}（{count}）', { label: t(finishLabel), count: pending.length }) : t(finishLabel)}</button>}
      </div>
    </header>

    {taskManager}

    <CommandPalette
      open={commandOpen}
      onClose={() => setCommandOpen(false)}
      review={displayReview}
      currentSceneId={scene.id}
      onSelectScene={id => switchScene(id)}
      onSelectTarget={target => {
        void showTargets([target]).then(() => {
          if (target.kind === 'node') openInspection([target], undefined, 'comments', true)
        })
      }}
      onOpenCode={target => {
        void showTargets([target]).then(() => openInspection([target], undefined, 'code', true))
      }}
      onOpenComment={id => openThread(id)}
      onLocateEntry={() => graph.current?.focusEntry()}
      onFitGraph={() => graph.current?.fitGraph()}
      onStartReview={startReview}
      onToggleMode={toggleEffectiveColorMode}
      onToggleFocus={toggleFocus}
      onOpenSettings={() => changeSettingsOpen(true)}
      onOpenTasks={openTasks}
      hasComments={review.comments.length > 0}
    />

    <div className="workspace-notifications">
      {session.error && <div className="notice error" role="alert"><p>{translateError(session.error, locale)}</p><button className="button" onClick={session.retry}>{t('重新连接')}</button>{session.pendingRecovery && <><button className="button" onClick={() => download(session.pendingRecovery!, 'logic-margin-unsent.json')}>{t('导出未同步意见')}</button><button className="button" disabled={session.busy} onClick={() => void backupAndRecoverSession()}>{t('备份未同步意见并恢复服务端版本')}</button></>}</div>}
      {focusMode && displaySaveState.includes('失败') && <div className="notice error" role="alert"><p>{translateError(displaySaveState, locale)}</p><button className="button" onClick={() => void exportReview()}>{t('导出评审')}</button></div>}
      {notice && <div className="notice error" role="alert"><p>{renderMessage(notice)}</p><button className="icon-button button" aria-label={t('关闭提示')} onClick={() => setNotice('')}><X size={15} /></button></div>}
      {status && <div className="notice status-notice" role="status"><p>{t(status)}</p><button className="icon-button button" aria-label={t('关闭状态提示')} onClick={() => setStatus('')}><X size={15} /></button></div>}
      {Object.entries(recovery).map(([key, raw]) => raw !== null && <div className="notice error" key={key}><p>{t(key === 'review' ? '自动保存已暂停，避免覆盖损坏的记录。' : key === 'drafts' ? '草稿原始数据已保留，自动保存暂停。' : '评审历史原始数据已保留，自动保存暂停。')}</p><button className="button" onClick={() => { download(raw, `logic-margin-${key}-recovery.txt`, 'text/plain'); setRecovery(current => ({ ...current, [key]: null })); setNotice('') }}>{t(key === 'review' ? '备份原记录并启用保存' : key === 'drafts' ? '备份草稿原记录并启用保存' : '备份历史原记录并启用保存')}</button></div>)}
      {draftSaveError && <div className="notice error" role="alert"><p>{t(draftSaveError)}</p><button className="button" onClick={() => download(JSON.stringify(drafts, null, 2), 'logic-margin-drafts.json')}>{t('导出草稿')}</button></div>}
      {historySaveError && <div className="notice error" role="alert"><p>{t(historySaveError)}</p><button className="button" onClick={() => download(JSON.stringify(history, null, 2), 'logic-margin-record-history.json')}>{t('导出评审记录')}</button></div>}
    </div>

    <div className={`workspace ${panelOpen ? 'panel-open' : 'panel-closed'} ${navOpen ? 'nav-open' : 'nav-collapsed'}${panelOpen && sidebarWidths.right > sidebarWidths.rightLayout ? ' inspector-overlay' : ''}`}
      style={{ '--sidebar-size': `${sidebarWidths.left}px`, '--inspector-size': `${sidebarWidths.right}px`, '--inspector-layout-size': `${sidebarWidths.rightLayout}px` } as React.CSSProperties}>
      {navOpen && !compactToolbar && !focusMode && <SidebarResize side="left" width={sidebarWidths.left} max={sidebarWidths.leftMax} onChange={width => sidebarWidths.change('left', width)} />}
      {panelOpen && !compactToolbar && !focusMode && <SidebarResize side="right" width={sidebarWidths.right} max={sidebarWidths.rightMax} onChange={width => sidebarWidths.change('right', width)} />}
      <button className="nav-shade" aria-label={t('关闭场景导航')} onClick={() => setNavOpen(false)} />

      {/* Left Scene Rail ("审阅微轨") */}
      <aside id="scene-navigation" className="sidebar" aria-label={t('评审场景')}>
        <button className="button sidebar-close" aria-label={t('收起场景列表')} onClick={() => setNavOpen(false)}><X size={15} />{t('收起场景')}</button>
        <div className="navigation-heading"><span>{t('流程场景')}</span><span>{displayReview.scenes.length}</span></div>
        <nav className="scene-nav-list">{displayReview.scenes.map((item, index) => {
          const offset = index - displayReview.scenes.findIndex(entry => entry.id === scene.id)
          const st = sceneStats.get(item.id) ?? { steps: 0, open: 0, needsReview: 0, totalComments: 0, changed: 0 }
          const active = scene.id === item.id
          return <div key={item.id} className={`scene-row-wrap${active ? ' is-active' : ''}`}>
            <button className={`scene-button ${active ? 'active' : ''}`}
              {...(offset === -1 ? shortcutProps('previousScene', item.title) : offset === 1 ? shortcutProps('nextScene', item.title) : {})}
              onClick={() => switchScene(item.id)} aria-current={active ? 'page' : undefined}>
              <span className="scene-number">{String(index + 1).padStart(2, '0')}</span>
              <span className="scene-text">
                <strong>{item.title}</strong>
                <small>
                  {t('{count} 步', { count: st.steps })}
                  {st.changed > 0 && <span className="scene-delta"> · ~{st.changed}</span>}
                </small>
              </span>
              <span className="scene-status-tail">
                {st.needsReview > 0
                  ? <span className="scene-pill is-warn" title={t('{count} 待复核', { count: st.needsReview })}>{st.needsReview}</span>
                  : st.open > 0
                    ? <span className="scene-pill is-margin" title={t('{count} 待处理', { count: st.open })}>{st.open}</span>
                    : st.totalComments > 0
                      ? <span className="scene-pill is-ok" title={t('已清空')}><Check size={10} /></span>
                      : null}
              </span>
            </button>
            {!historical && <button type="button" className="scene-quick-note" aria-label={t('批注场景：{title}', { title: item.title })} title={t('批注此场景')} onClick={() => openComposer([{ kind: 'scene', id: item.id }])}><Plus size={12} aria-hidden="true" /></button>}
          </div>
        })}</nav>
        <div className="sidebar-footer">
          <button type="button" className="button subtle sidebar-tasks-btn" {...shortcutProps('taskManager', t('全部任务'))} onClick={openTasks}>
            <FolderKanban size={14} aria-hidden="true" />
            <span>{t('全部任务')}</span>
          </button>
        </div>
      </aside>

      <main className="review-main">
        {focusMode && <div className="focus-exit-pill" data-keep-composer>
          <span>{scene.title}</span>
          <button type="button" className="button subtle focus-toggle" {...shortcutProps('focusCanvas', t('退出专注'))} aria-label={t('退出专注')} aria-pressed="true" onClick={toggleFocus}><Minimize2 size={14} /><span>{t('退出专注')}</span></button>
        </div>}

        {submitting && <section className="feedback-summary" aria-label={t(hasFeedback ? '提交本轮意见' : finishLabel)}>
          <h3>{t(hasFeedback ? SESSION_ID ? '提交本轮意见' : '生成本轮意见包' : finishLabel)}</h3>
          {hasFeedback && <p>{t('{count} 条新意见 · {drafts} 份本版本草稿。', { count: pending.length, drafts: currentDrafts.length })}</p>}
          {hasFeedback && <p>{SESSION_ID ? t('提交会固定当前流程与源码版本，并通知等待中的代理。') : t('意见包固定当前流程与源码版本，生成后需要交给代理。')}</p>}
          {needsReviewCount > 0 && <p>{t('{count} 条意见待复核。请核对新版流程与代理回复，再确认已解决或仍需处理。仍需处理的意见可再次提交给代理。', { count: needsReviewCount })}</p>}
          {currentDrafts.length > 0 && <p>{hasFeedback ? t('草稿可以先保存后提交，也可以留到下一轮；旧版本草稿始终保留。') : t('{count} 份草稿将继续保留，不会随本次完成审查提交或清除。', { count: currentDrafts.length })}</p>}
          {!unresolved.length && <p>{t(SESSION_ID ? '当前流程没有尚待处理的意见。确认后将保存本轮通过记录，并通知等待中的代理。' : '当前流程没有尚待处理的意见。确认后将保存本轮通过记录。')}</p>}
          <div className="tool-group">
            {needsReviewCount > 0 && <button className="button primary" disabled={reviewBlocked} onClick={startReview}>{t('开始逐条复核')}</button>}
            {hasFeedback && currentDrafts.length > 0 && <button className="button primary" disabled={sessionBlocked || historical || sessionAction} onClick={() => void generateFeedback(true)}>{t('保存草稿并提交')}</button>}
            {hasFeedback && <button className={`button ${currentDrafts.length ? '' : 'primary'}`} disabled={sessionBlocked || historical || sessionAction || !pending.length} onClick={() => void generateFeedback(false)}>{sessionAction ? t('正在提交…') : currentDrafts.length ? t('仅提交已保存意见') : SESSION_ID ? t('提交给代理') : t('生成意见包')}</button>}
            {!unresolved.length && <button className="button primary" disabled={!canApprove} onClick={() => void approve()}>{sessionAction ? t('正在确认…') : t('确认整轮通过')}</button>}
            <button className="button" onClick={() => setSubmitting(false)}>{t('取消')}</button>
          </div>
        </section>}

        {publicationPending && <div className="revision-banner publication-pending" role="status">
          <span className="pulse-dot" aria-hidden="true" />
          <div>
            <strong>{t('修改中，新版尚未发布')}</strong>
            <p>{t('当前仍是 {round} 的流程图。代理交流回复不代表修改已完成；新版发布后才能确认处理结果。', { round: roundLabel(session.session!.round) })}</p>
          </div>
        </div>}

        {(viewBaseline || historical) && <div className="revision-banner historical-banner">
          <span>{viewBaseline ? baselinePlanning ? t('在基线 B 上提出改造意见，提交后交给代理实现。') : t('正在查看固定基线 B，可针对原流程批注。') : t('正在查看 {round} 的历史流程 · 只读。', { round: roundLabel(activeRound) })}</span>
          {!baselinePlanning && <button className="button subtle" onClick={() => void switchRound(session.session?.round ?? 1)}>{session.session ? t('返回当前 {round}', { round: roundLabel(session.session.round) }) : t('返回修改后')}</button>}
        </div>}

        <GraphCanvas
          ref={graph}
          key={canvasKey}
          review={displayReview}
          sceneId={scene.id}
          selection={selection}
          setSelection={graphSelection}
          changes={graphChanges}
          mode={mode}
          onModeChange={setMode}
          showMinimap={showMinimap}
          onToggleMinimap={() => changeShowMinimap(!showMinimap)}
          showNodeCode={showNodeCode}
          focusMode={focusMode}
          onToggleFocus={toggleFocus}
          precomputeSessionId={session.session?.id}
          readingScopeKey={JSON.stringify([SESSION_ID ?? review.id, scene.id])}
          comparisonReview={viewBaseline || (roundHistorical && !comparingBaseline && activeRound === previousRound) ? review : !roundHistorical ? baselineReview : undefined}
          flowPulse={flowPulse}
          onSelectIntent={replayFlow}
          onHoverIntent={discussionTargets || composer ? undefined : replayFlow}
          readOnly={historical}
          viewportKey={canvasKey}
          changeSide={viewBaseline || historical ? 'before' : 'after'}
          commentOrder={commentOrder}
          onOpenComposer={openComposer}
          onOpenInspection={(targets, at, targetTab) => openInspection(targets, at, targetTab)}
          onNodeActivate={handleNodeActivate}
          onOpenThread={openCanvasThread}
          onViewportChange={reposition}
        />
      </main>

      <aside id="node-inspector" className={`inspector ${panelOpen ? 'is-open' : ''}${windowDocked ? ' node-window-docked' : ''}`} aria-label={t('步骤详情与批注')}>
        <div className="inspector-tabs" role="group" aria-label={t('评审面板内容')} data-keep-composer>
          <button className={tab === 'comments' ? 'active' : ''} {...shortcutProps('showDiscussion', t('讨论'))} aria-pressed={tab === 'comments'} onClick={() => openPanel('comments')}>{t('讨论 {count}', { count: review.comments.length })}</button>
          <button className={tab === 'detail' ? 'active' : ''} {...shortcutProps('showDetails', t('详情'))} aria-pressed={tab === 'detail'} onClick={() => openPanel('detail')}>{t('详情')}</button>
          {(drafts.length > 0 || tab === 'drafts') && <button className={tab === 'drafts' ? 'active' : ''} aria-pressed={tab === 'drafts'} onClick={() => openPanel('drafts')}>{t('草稿 {count}', { count: drafts.length })}</button>}
          <button className={tab === 'changes' ? 'active' : ''} aria-pressed={tab === 'changes'} onClick={() => openPanel('changes')}>{t('变化')}</button>
          <button className="button subtle icon-button" aria-label={t('收起侧栏')} onClick={() => { if (!canNavigateReview()) return; setPanelOpen(false); if (docked) closeComposer() }}><X size={15} /></button>
        </div>
        <div className="inspector-body" hidden={windowDocked}>
          {tab === 'changes' && !baseline && <div className="empty-state">
            {hasTaskBaseline || previousRound >= 1 ? <><p role={comparisonError ? 'alert' : 'status'}>{comparisonError ? translateError(comparisonError, locale) : t('正在读取修改前流程…')}</p><button className="button" onClick={() => void loadComparison()}>{t('重新读取')}</button></>
              : <><h3>{t('未提供修改前基线')}</h3><p>{t('请让发起评审的代理补入原版流程图及源码基线，再核对本次修改。')}</p></>}
          </div>}
          {tab === 'changes' && baseline && sessionChanges && <>
            <section className="detail-section publication-summary"><h3>{baselinePlanning ? t('基线改造评审') : `${baseline.label} → ${session.session ? roundLabel(session.session.round) : t('当前')}`}</h3>
              {comparingBaseline ? <p className="muted">{t('基线版本 {revision} · {commit}', { revision: baseline.review.revision, commit: baseline.review.snapshot.commit })}</p> : <><p>{publication?.summary ?? t('此轮由旧版客户端发布，未记录发布说明。')}</p>{publication?.unchangedReason && <p>{t('流程未变原因：{reason}', { reason: publication.unchangedReason })}</p>}{publication && <p className="muted">{t('已核验 {count} 个源文件 · {date}', { count: publication.source.files.length, date: new Date(publication.source.checkedAt).toLocaleString(locale) })}</p>}</>}
              {!!(changes.added.length + changes.changed.length + changes.removed.length) && <button className="button" onClick={() => {
                const targets = [...changes.changed, ...changes.added, ...changes.removed].filter(target => targetExists(displayReview, target) && targetSceneId(displayReview, target) === scene.id)
                if (targets.length) graph.current?.focusRelated(targets)
              }}>{t('聚焦当前场景改动')}</button>}
            </section>
            {baselinePlanning ? <p className="muted">{t('请在基线图上提出改造要求。代理修改实现并发布 R1 后，在这里核对相对基线的变化。')}</p> : <RevisionChangesPanel before={baseline.review} after={review} changes={sessionChanges} comparisonLabel={comparingBaseline ? t('本次改动') : t('本轮变化')} onLocate={(target, side) => {
              if (side === 'before' && comparingBaseline) void showBaseline([target])
              else void showTargets([target], side === 'before' ? previousRound : session.session?.round ?? 1)
            }} />}
          </>}
          {tab === 'detail' && <>
            {!selection.length ? <div className="empty-state"><MousePointer2 size={24} /><h3>{t('选择一个步骤')}</h3><p>{t('点击图中步骤或连线，查看规则说明。')}</p></div> : <div className="inspector-heading"><span className="project-label">{selectedNode ? t(kindLabels[selectedNode.kind]) : selectedEdge ? t('连线与条件') : t('已选 {count} 项', { count: selection.length })}</span><h3 className="panel-title">{selectedNode?.title ?? selectedEdge?.label ?? t('这一段流程')}</h3></div>}
            {selectedNode && <>
              {selectedNode.detail && selectedNode.detail !== selectedNode.summary && <section className="detail-section"><h3>{t('规则说明')}</h3><p>{selectedNode.detail}</p></section>}
              {(selectedNode.input || selectedNode.output) && <details className="detail-section data-details"><summary>{t('输入与输出')}</summary><div className="state-change"><div><span>{t('输入')}</span><strong>{selectedNode.input || t('未提供')}</strong></div><ArrowRight size={15} /><div><span>{t('输出')}</span><strong>{selectedNode.output || t('未提供')}</strong></div></div></details>}
            </>}
            {selectedEdge && <section className="detail-section"><h3>{t('流转条件')}</h3><p>{selectedEdge.detail}</p><p>{displayTargetLabel(displayReview, { kind: 'node', id: selectedEdge.source })} → {displayTargetLabel(displayReview, { kind: 'node', id: selectedEdge.target })}</p></section>}
            {selection.length > 1 && <div className="selection-list">{selection.map(target => <div className="selection-item" key={keyOf(target)}><span>{displayTargetLabel(displayReview, target)}</span><button className="button icon-button" aria-label={t('移除选择：{label}', { label: displayTargetLabel(displayReview, target) })} onClick={() => setSelection(current => current.filter(item => keyOf(item) !== keyOf(target)))}><X size={13} /></button></div>)}</div>}
            {selectedComments.length > 0 && <section className="detail-section target-discussions" aria-label={t('所选对象的相关讨论')}><button className="button" onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); openThread(selectedComments[0].id, { x: rect.left, y: rect.bottom }, selection, false) }}><MessageSquare size={14} />{t('查看相关讨论 {count}', { count: selectedComments.length })}</button></section>}
          </>}
          {tab === 'comments' && <>
            {!!review.comments.length && <div className="review-navigation"><p>{pending.length > 0 ? t('{count} 条尚未确认 · {pending} 条可提交', { count: unresolved.length, pending: pending.length }) : t('{count} 条尚未确认', { count: unresolved.length })}</p>{!continuous && !reviewBlocked && unresolved.length > 0 && <button className="button" onClick={startReview}>{t('开始逐条复核')}</button>}{continuous && <button className="button subtle" onClick={() => setContinuous(false)}>{t('退出连续复核')}</button>}</div>}
            {!!review.comments.length && <div className="comment-filter" aria-label={t('筛选批注')}>{(['all', 'open', 'needs-review', 'resolved'] as const).map(item => <button key={item} className={activeFilter === item ? 'active' : ''} aria-pressed={activeFilter === item} onClick={() => { if (canNavigateReview()) setFilter(item) }}>{t(item === 'all' ? '全部' : statusLabels[item])} <span className="filter-count">{commentCounts[item]}</span></button>)}</div>}
            {!visibleComments.length && <div className="empty-state">
              <MessageSquare size={24} />
              <h3>{review.comments.length ? t('此状态下暂无批注') : t('让意见落在具体流程上')}</h3>
              <p>{t('在图中选择步骤、连线或一段流程，也可以批注遗漏的场景。')}</p>
              {!historical && !review.comments.length && <div className="empty-state-actions">{scopeButtons}</div>}
            </div>}
            <CommentThreads {...threadProps} comments={visibleComments} openThread={openThread} />
            {SESSION_ID ? !!session.session?.history.length && <details className="record-list"><summary>{t('会话评审记录 · {count}', { count: session.session.history.length })}</summary>{session.session.history.slice().reverse().map(record => <div className="draft-entry" key={record.id}><strong>{record.kind === 'logic-margin-feedback' ? t('已提交的意见包') : t('整轮通过记录')}</strong><small>{roundLabel(record.round)} · {record.revision} · {new Date(record.createdAt).toLocaleString(locale)}</small><button className="button" onClick={() => void downloadRecord(record.id)}>{t('下载固定记录')}</button></div>)}</details> : !!history.filter(record => record.review.id === review.id).length && <details className="record-list"><summary>{t('本地评审记录 · {count}', { count: history.filter(record => record.review.id === review.id).length })}</summary>{history.filter(record => record.review.id === review.id).slice().reverse().map(record => <div className="draft-entry" key={record.id}><strong>{record.kind === 'logic-margin-feedback' ? t('意见包 · 待交给代理') : t('整轮通过记录')}</strong><small>{record.review.revision} · {new Date(record.createdAt).toLocaleString(locale)}</small><button className="button" onClick={() => download(JSON.stringify(record, null, 2), `${filename(record.review.id)}-${record.id}.json`)}>{t('下载固定记录')}</button></div>)}</details>}
          </>}
          {tab === 'drafts' && <section className="draft-list"><p className="muted">{t('未保存的内容自动保留。旧版本草稿可导出核对。')}</p>{!drafts.length && <div className="empty-state"><p>{t('没有未保存的意见。')}</p></div>}{drafts.map(draft => {
            const valid = validDrafts.some(item => item.key === draft.key)
            return <article className="draft-entry" key={draft.key}><strong>{draft.replyTo ? t('讨论回复 · ') : ''}{(valid ? draft.targets.map(target => displayTargetLabel(draft.basis === 'baseline' && taskBaseline ? taskBaseline : review, target)) : draft.labels).join(' · ')}</strong><small>{draft.revision}{!valid && t(' · 旧版本或原目标不可用')}</small><p>{draft.body}</p>
              <div className="tool-group">{valid && <button className="button" disabled={historical} onClick={() => { if (!canNavigateReview()) return; if (draft.basis === 'baseline') void showBaseline(draft.targets); else void showTargets(draft.targets); setComposer(draft); setDiscussionTargets(draft.targets); setWindowTab('comments'); setDocked(true); setPanelOpen(true) }}>{t('继续编辑')}</button>}
                <details className="draft-options"><summary className="button subtle">{t('更多操作')}</summary><div><button className="button" onClick={() => download(JSON.stringify(draft, null, 2), `logic-margin-draft-${filename(draft.revision)}.json`)}>{t('导出这份草稿')}</button><button className="button subtle" onClick={() => { download(JSON.stringify(draft, null, 2), `logic-margin-draft-${filename(draft.revision)}.json`); remember({ ...draft, body: '' }) }}>{t('导出并移除草稿')}</button></div></details>
              </div>
            </article>
          })}{drafts.length > 1 && <button className="button" onClick={() => download(JSON.stringify(drafts, null, 2), 'logic-margin-drafts.json')}>{t('导出全部草稿')}</button>}</section>}
        </div>

        <CommentComposer
          draft={composer ? { ...composer, labels: composer.targets.map(target => displayTargetLabel(composer.basis === 'baseline' && taskBaseline ? taskBaseline : review, target)) } : null}
          docked={docked}
          position={position}
          onInteract={stopFlow}
          onBackToAll={() => openPanel('comments')}
          allCommentsCount={review.comments.length}
          navigation={windowTargets && threadId && reviewQueue.includes(threadId) ? {
            index: reviewQueue.indexOf(threadId), total: reviewQueue.length, busy: navigationBusy,
            onPrevious: () => navigateReviewItem(-1), onNext: () => navigateReviewItem(1),
          } : undefined}
          inspection={windowTargets ? {
            key: JSON.stringify([displayReview.revision, displayReview.snapshot.fingerprint, viewBaseline, activeRound, windowTargets]),
            title: windowTargets.length > 1 ? t('所选 {count} 项 · {labels}', { count: windowTargets.length, labels: windowTargets.map(target => displayTargetLabel(displayReview, target)).join(locale === 'en' ? ' · ' : '、') }) : windowTargets.map(target => displayTargetLabel(displayReview, target)).join('') || t('选择一个步骤'),
            context: `${viewBaseline ? `${t('基线 B')} · ` : session.session ? `${roundLabel(activeRound)} · ` : ''}${displayReview.revision}${historical ? t(' · 只读') : ''}`,
            tab: windowTab, onTabChange: setWindowTab,
            commentCount: discussionComments.length,
            codeBadge: windowEvidenceCount,
            detail: <TargetDetails review={displayReview} targets={windowTargets} omitSingleTitle />,
            code: <>{viewBaseline && <p className="muted">{t('当前查看基线 B，以下为原版代码依据。')}</p>}{codeError ? <p role="alert">{translateError(codeError, locale)}</p> : <NodeCodeDiff split={codeSplit} onSplitChange={changeCodeSplit} precomputeContext={codePrecompute} before={codeBefore} after={displayReview} targets={windowTargets} beforeLabel={comparingBaseline ? t('基线 B') : roundLabel(activeRound - 1)} afterLabel={viewBaseline ? t('基线 B') : session.session ? roundLabel(activeRound) : t('当前评审')} onCiteCode={!historical && !sessionBlocked ? citeCodeInComment : undefined} />}</>,
          } : undefined}
          discussion={discussionTargets ? {
            key: discussionTargets.map(keyOf).join('|'),
            title: discussionTargets.map(target => displayTargetLabel(displayReview, target)).join(locale === 'en' ? ' · ' : '、') || t('选择一个步骤'),
            context: `${viewBaseline ? `${t('基线 B')} · ` : session.session ? `${roundLabel(activeRound)} · ` : ''}${displayReview.revision}${historical ? t(' · 只读') : ''}`,
            content: <>{historical && <p className="muted">{t('历史流程只读，讨论显示当前处理状态。')}</p>}{!discussionComments.length && <p className="muted">{t(discussionTargets.length ? '这个步骤还没有批注。' : '选择步骤后，可在这里继续查看讨论、详情和代码。')}</p>}<CommentThreads {...threadProps} idPrefix="discussion-thread" comments={discussionComments} openComposer={openDiscussionComposer} continuous={continuous} />{!!discussionTargets.length && !composer && !historical && <button className="button node-window-new-comment" {...shortcutProps('addComment', t('添加新批注'))} disabled={sessionBlocked} onClick={() => openDiscussionComposer(discussionTargets)}><Plus size={14} />{t('添加新批注')}</button>}</>,
            replyLabel: composer?.replyTo ? t('回复意见 #{number}', { number: review.comments.findIndex(comment => comment.id === composer.replyTo) + 1 }) : undefined,
            onCollapse: () => closeComposer(false),
          } : undefined}
          onChange={body => { if (composer) { const next = { ...composer, body, updatedAt: new Date().toISOString() }; setComposer(next); remember(next) } }}
          onSave={saveComposer}
          onClose={() => { if (!canNavigateReview()) return; if (docked) setPanelOpen(false); if (discussionTargets) closeDiscussion(); else closeComposer() }}
          onToggle={() => { setDocked(current => !current); setPanelOpen(!docked); if (!docked) setFocusMode(false) }}
        />
      </aside>
    </div>
  </div>
}
