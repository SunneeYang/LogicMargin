import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, Background, MiniMap, Handle, Position, SelectionMode,
  MarkerType, useNodesState, useEdgesState, useUpdateNodeInternals,
} from '@xyflow/react'
import type { AriaLabelConfig, EdgeChange, Node, NodeChange, NodeProps, OnSelectionChangeParams, ReactFlowInstance, Viewport } from '@xyflow/react'
import { BookOpen, Code2, Diamond, Flag, Focus, Hand, Info, LogOut, Map as MapIcon, Maximize2, MessageSquare, Minus, Play, Plus, Scan, Square, X } from 'lucide-react'
import type { CommentStatus, ReviewChanges, ReviewComment, ReviewDocument, ReviewEdge, ReviewNode, Target } from './types.ts'
import { indexGraph, indexGraphComments, sceneEntryNodeIds, targetKey as keyOf } from './graph-index.ts'
import { layoutGraph } from './graph-layout.ts'
import { availableScopeNodeIds, comparisonLayout, graphBounds, relatedNodeIds } from './graph-focus.ts'
import type { LayoutNode } from './graph-layout.ts'
import { layoutInput } from './precompute.ts'
import { usePrecomputedLayout } from './use-precomputed-layout.ts'
import GraphEdge, { relationColors } from './GraphEdge.tsx'
import type { FlowEdge, FlowRelation } from './GraphEdge.tsx'
import GraphLegend from './GraphLegend.tsx'
import { useI18n } from './i18n.ts'
import { ariaShortcut, formatShortcut } from './shortcuts.ts'
import type { ShortcutAction } from './shortcuts.ts'
import { useShortcutSettings } from './use-shortcuts.ts'

type Point = { x: number; y: number }
type TargetRect = { left: number; right: number; top: number; bottom: number }

export interface GraphCanvasProps {
  review: ReviewDocument
  sceneId: string
  selection: Target[]
  setSelection: (targets: Target[]) => void
  changes: ReviewChanges & { evidenceChanged?: Target[] }
  mode: 'pan' | 'select'
  onModeChange: (mode: 'pan' | 'select') => void
  showMinimap: boolean
  onToggleMinimap: () => void
  showNodeCode: boolean
  focusMode?: boolean
  onToggleFocus?: () => void
  onOpenComposer: (targets: Target[], point?: Point) => void
  onOpenInspection: (targets: Target[], point?: Point, tab?: 'comments' | 'code') => void
  onNodeActivate?: (target: Target) => void
  onOpenThread: (commentId: string, point?: Point, target?: Target) => void
  onViewportChange?: () => void
  readOnly?: boolean
  viewportKey?: string
  changeSide?: 'before' | 'after'
  commentOrder?: string[]
  flowPulse?: number
  onSelectIntent?: () => void
  onHoverIntent?: () => void
  comparisonReview?: ReviewDocument
  focusTargets?: Target[]
  readingScopeKey?: string
  precomputeSessionId?: string
}

export interface GraphCanvasHandle {
  getTargetRect: (targets: Target[]) => TargetRect | null
  getCanvasRect: () => DOMRect | null
  focusTargets: (targets: Target[]) => void
  focusRelated: (targets: Target[]) => void
  revealTargets: (targets: Target[], bottom: number) => void
  fitGraph: () => void
  readingView: () => void
  focusEntry: () => void
  zoomIn: () => void
  zoomOut: () => void
}

type FlowNode = Node<{
  item: ReviewNode
  count: number
  commentStatus?: CommentStatus
  change?: ChangeKind
  isEntry: boolean
  showNodeCode: boolean
  layout: LayoutNode
  onComment: (target: Target, point: Point) => void
  onOpenCode: (target: Target) => void
}, 'review'>

const kindLabels = { action: '操作', decision: '判断', result: '结果', failure: '失败出口' }
const kindIcons = { action: Square, decision: Diamond, result: Flag, failure: LogOut }
type ChangeKind = 'added' | 'changed' | 'removed' | 'evidence'
const changeLabels: Record<ChangeKind, string> = { added: '新增', changed: '已修改', removed: '已移除', evidence: '依据更新' }
const changeColors: Record<ChangeKind, string> = { added: 'var(--color-success)', changed: 'var(--color-warning)', removed: 'var(--color-error)', evidence: 'var(--color-accent)' }
const savedViewports = new Map<string, { viewport: Viewport; width: number }>()
const savedReadingScopes = new Map<string, string[]>()
const EMPTY_NODES: ReviewNode[] = []
const EMPTY_EDGES: ReviewEdge[] = []
const EMPTY_COMMENTS: ReviewComment[] = []
const EMPTY_LAYOUT: ReturnType<typeof layoutGraph> = { nodes: new Map(), edges: new Map(), usesAuthoredPositions: false }

const portSides = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left }

function shortPath(path: string) {
  const parts = path.split('/')
  return parts.length > 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : path
}

const ReviewNodeView = memo(function ReviewNodeView({ data }: NodeProps<FlowNode>) {
  const { t } = useI18n()
  const KindIcon = kindIcons[data.item.kind]
  const firstEvidence = data.showNodeCode && data.item.evidence.length ? data.item.evidence[0] : undefined
  const statusClass = data.count ? `has-notes note-status-${data.commentStatus ?? 'open'}` : 'is-empty'

  return <div className={`review-node kind-${data.item.kind}${data.isEntry ? ' is-entry' : ''}${data.count ? ' has-comment' : ''}${data.change ? ` revision-${data.change}` : ''}`}
    data-entry={data.isEntry ? 'true' : undefined}>
    {data.layout.ports.map(port => <Handle key={port.id} id={port.id} type={port.type} position={portSides[port.side]}
      style={port.side === 'top' || port.side === 'bottom' ? { left: port.offset } : { top: port.offset }} />)}
    {data.isEntry && <span className="node-entry-badge" aria-label={t('流程起点')}>
      <Play size={9} fill="currentColor" aria-hidden="true" />
      <span>{t('起点')}</span>
    </span>}
    <button className={`node-comment-button nodrag nopan ${statusClass}`}
      aria-label={data.count ? t('讨论：{title}（{count} 条）', { title: data.item.title, count: data.count }) : t('讨论：{title}', { title: data.item.title })}
      title={t('打开讨论、详情与代码对照')} data-keep-composer
      onClick={event => {
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        data.onComment({ kind: 'node', id: data.item.id }, { x: rect.right, y: rect.bottom })
      }}>
      {data.count ? <>
        <span className="margin-tab-dot" aria-hidden="true" />
        <span>{data.count}</span>
      </> : <Plus size={13} aria-hidden="true" />}
    </button>
    <div className="node-topline">
      <span className={`node-kind kind-chip-${data.item.kind}`}><KindIcon aria-hidden="true" />{t(kindLabels[data.item.kind])}</span>
      {data.change && <span className={`badge revision-badge revision-${data.change}`}>{t(changeLabels[data.change])}</span>}
    </div>
    <strong className="node-title">{data.item.title}</strong>
    {data.item.summary && <p className="node-summary">{data.item.summary}</p>}
    {firstEvidence && <button type="button" className="node-code-foot nodrag nopan" data-keep-composer
      aria-label={t('查看此步骤代码 diff')} title={`${firstEvidence.path}:${firstEvidence.startLine}–${firstEvidence.endLine}`}
      onClick={event => {
        event.stopPropagation()
        data.onOpenCode({ kind: 'node', id: data.item.id })
      }}>
      <Code2 size={12} aria-hidden="true" />
      <span className="node-code-path">{shortPath(firstEvidence.path)}</span>
      <span className="node-code-lines">{firstEvidence.startLine}–{firstEvidence.endLine}{data.item.evidence.length > 1 ? ` +${data.item.evidence.length - 1}` : ''}</span>
    </button>}
  </div>
})

const nodeTypes = { review: ReviewNodeView }
const edgeTypes = { review: GraphEdge }
function NodeMeasurements({ nodes, onReady }: { nodes: FlowNode[]; onReady: (nodes: FlowNode[]) => void }) {
  const updateNodeInternals = useUpdateNodeInternals()
  useEffect(() => {
    if (!nodes.length) return
    updateNodeInternals(nodes.map(node => node.id))
    const frame = requestAnimationFrame(() => onReady(nodes))
    return () => cancelAnimationFrame(frame)
  }, [nodes, onReady, updateNodeInternals])
  return null
}
const directionLabels: Record<string, string> = { left: '左', right: '右', up: '上', down: '下' }

const GraphCanvas = memo(forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas({
  review, sceneId, selection, setSelection, changes, mode, onModeChange,
  showMinimap, onToggleMinimap, showNodeCode, focusMode = false, onToggleFocus,
  onOpenComposer, onOpenInspection, onNodeActivate, onOpenThread, onViewportChange, readOnly = false,
  viewportKey, changeSide = 'after', commentOrder,
  flowPulse = 0, onSelectIntent, onHoverIntent, comparisonReview, focusTargets, readingScopeKey, precomputeSessionId,
}, ref) {
  const { t, locale } = useI18n()
  const { bindings } = useShortcutSettings()
  function shortcutProps(action: ShortcutAction, label: string) {
    const binding = bindings[action]
    return { title: binding ? `${label} · ${formatShortcut(binding)}` : label, 'aria-keyshortcuts': binding ? ariaShortcut(binding) : undefined }
  }
  const graphAriaLabels = useMemo<AriaLabelConfig>(() => ({
    'controls.ariaLabel': t('流程图控制'),
    'controls.zoomIn.ariaLabel': t('放大流程'),
    'controls.zoomOut.ariaLabel': t('缩小流程'),
    'controls.fitView.ariaLabel': t('显示完整流程'),
    'controls.interactive.ariaLabel': t('切换交互模式'),
    'node.a11yDescription.default': t('按回车或空格选择步骤。按住 Shift 可多选。'),
    'node.a11yDescription.keyboardDisabled': t('按回车或空格选择步骤。按住 Shift 可多选。'),
    'node.a11yDescription.ariaLiveMessage': ({ direction, x, y }) => t('已将所选节点向{direction}移动。新位置：x {x}，y {y}', { direction: t(directionLabels[direction] ?? direction), x, y }),
    'edge.a11yDescription.default': t('按回车或空格选择连线。按住 Shift 可多选。'),
    'minimap.ariaLabel': t('流程缩略图'),
    'handle.ariaLabel': t('连接端口'),
  }), [t, locale])
  const [nodes, setNodes, applyNodeChanges] = useNodesState<FlowNode>([])
  const [edges, setEdges, applyEdgeChanges] = useEdgesState<FlowEdge>([])
  const [readyHandles, setReadyHandles] = useState(new Map<string, ReadonlySet<string>>())
  const [nodeSizes, setNodeSizes] = useState(new Map<string, { width: number; height: number }>())
  const [zoom, setZoom] = useState(0.85)
  const [readingNodeIds, setReadingNodeIds] = useState<string[] | null>(() => {
    const nodes = review.nodes.filter(node => node.sceneId === sceneId)
    const saved = readingScopeKey ? savedReadingScopes.get(readingScopeKey) : undefined
    if (saved) return availableScopeNodeIds(saved, nodes)
    return focusTargets?.length ? relatedNodeIds(nodes, review.edges.filter(edge => edge.sceneId === sceneId), focusTargets) : null
  })
  const readingNodeIdsRef = useRef(readingNodeIds)
  readingNodeIdsRef.current = readingNodeIds
  const completeViewport = useRef<{ viewport: Viewport; width: number } | null>(null)
  const pendingViewport = useRef<{ viewport: Viewport; width: number } | null>(null)
  const selectionRef = useRef(selection)
  const canvasRef = useRef<HTMLDivElement>(null)
  const flowRef = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null)
  const marqueeRef = useRef(false)
  const layoutReady = useRef(false)
  const canvasSize = useRef({ width: 0, height: 0 })
  const layoutFrame = useRef(0)
  const pendingFocus = useRef<string[] | null>(null)
  const pendingElementFocus = useRef<string | null>(null)
  selectionRef.current = selection

  const graphIndex = useMemo(() => indexGraph(review.nodes, review.edges, review.scenes), [review.nodes, review.edges, review.scenes])
  const commentIndex = useMemo(() => indexGraphComments(review.comments, graphIndex.targetScenes), [review.comments, graphIndex])
  const sceneNodes = graphIndex.nodesByScene.get(sceneId) ?? EMPTY_NODES
  const sceneEdges = graphIndex.edgesByScene.get(sceneId) ?? EMPTY_EDGES
  const readingSet = useMemo(() => readingNodeIds ? new Set(readingNodeIds) : null, [readingNodeIds])
  const displayedNodes = useMemo(() => readingSet ? sceneNodes.filter(node => readingSet.has(node.id)) : sceneNodes, [sceneNodes, readingSet])
  const displayedEdges = useMemo(() => readingSet ? sceneEdges.filter(edge => readingSet.has(edge.source) && readingSet.has(edge.target)) : sceneEdges, [sceneEdges, readingSet])
  const boundaryEdges = useMemo(() => readingSet ? sceneEdges.filter(edge => readingSet.has(edge.source) !== readingSet.has(edge.target)) : [], [sceneEdges, readingSet])
  const displayedIds = useRef(new Set(displayedNodes.map(node => node.id)))
  displayedIds.current = new Set(displayedNodes.map(node => node.id))
  const comparisonKey = comparisonReview ? [review.snapshot.fingerprint, comparisonReview.snapshot.fingerprint].sort().join(':') : ''
  const savedViewportKey = viewportKey && comparisonKey ? `${viewportKey}:comparison:${comparisonKey}` : viewportKey
  const reference = useMemo(() => {
    if (!comparisonReview) return undefined
    const sharedScope = readingScopeKey ? savedReadingScopes.get(readingScopeKey) : undefined
    const comparisonScope = readingSet && sharedScope ? new Set(sharedScope) : readingSet
    const referenceNodes = comparisonReview.nodes.filter(node => node.sceneId === sceneId && (!comparisonScope || comparisonScope.has(node.id)))
    const referenceIds = new Set(referenceNodes.map(node => node.id))
    const referenceEdges = comparisonReview.edges.filter(edge => edge.sceneId === sceneId && referenceIds.has(edge.source) && referenceIds.has(edge.target))
    return { nodes: referenceNodes, edges: referenceEdges }
  }, [comparisonReview, sceneId, readingSet, readingScopeKey])
  const { layout: computedLayout, pending: layoutPending } = usePrecomputedLayout(precomputeSessionId,
    layoutInput(displayedNodes, displayedEdges, nodeSizes, reference), () => reference
      ? comparisonLayout(displayedNodes, displayedEdges, reference.nodes, reference.edges, nodeSizes)
      : layoutGraph(displayedNodes, displayedEdges, nodeSizes))
  const layout = computedLayout ?? EMPTY_LAYOUT
  const layoutPendingRef = useRef(layoutPending)
  layoutPendingRef.current = layoutPending
  const layoutRef = useRef(layout)
  layoutRef.current = layout

  const entryIds = useMemo(() => {
    const returnIds = new Set<string>()
    for (const [id, route] of layout.edges) if (route.kind === 'return') returnIds.add(id)
    return sceneEntryNodeIds(sceneNodes, sceneEdges, returnIds)
  }, [sceneNodes, sceneEdges, layout.edges])
  const entryIdsRef = useRef(entryIds)
  entryIdsRef.current = entryIds
  const sceneNodesRef = useRef(sceneNodes)
  sceneNodesRef.current = sceneNodes

  const multiObjectComments = commentIndex.multiObjectByScene.get(sceneId) ?? EMPTY_COMMENTS
  const commentNumbers = useMemo(() => commentOrder
    ? new Map(commentOrder.map((id, index) => [id, index + 1])) : commentIndex.numbers, [commentOrder, commentIndex])
  const targetChanges = useMemo(() => {
    const result = new Map<string, ChangeKind>()
    for (const target of changes.evidenceChanged ?? []) result.set(keyOf(target), 'evidence')
    for (const target of changes.changed) result.set(keyOf(target), 'changed')
    for (const target of changeSide === 'after' ? changes.added : changes.removed) result.set(keyOf(target), changeSide === 'after' ? 'added' : 'removed')
    return result
  }, [changes.evidenceChanged, changes.changed, changes.added, changes.removed, changeSide])

  const saveViewport = useCallback(() => {
    const flow = flowRef.current
    const canvas = canvasRef.current
    if (!savedViewportKey || !flow || !canvas || !layoutReady.current || readingNodeIdsRef.current) return
    savedViewports.delete(savedViewportKey)
    savedViewports.set(savedViewportKey, { viewport: flow.getViewport(), width: canvas.clientWidth })
    if (savedViewports.size > 200) savedViewports.delete(savedViewports.keys().next().value!)
  }, [savedViewportKey])

  const focusReading = useCallback((nodeIds?: string[]) => {
    const flow = flowRef.current
    const canvas = canvasRef.current
    if (!flow || !canvas) return Promise.resolve(false)
    const ids = nodeIds ?? selectionRef.current.flatMap(target => {
      if (target.kind === 'node') return [target.id]
      const edge = target.kind === 'edge' ? flow.getEdge(target.id) : undefined
      return edge ? [edge.source, edge.target] : []
    })
    const items = flow.getNodes()
    const targets = items.filter(node => ids.includes(node.id))
    const fallback = items.filter(node => entryIdsRef.current.has(node.id))
    const pool = targets.length ? targets : fallback.length ? fallback : items
    const anchor = pool.reduce<FlowNode | undefined>((first, node) =>
      !first || node.position.y < first.position.y ? node : first, undefined)
    if (!anchor) return Promise.resolve(false)
    const bounds = flow.getNodesBounds([anchor])
    return flow.setViewport({ x: (canvas.clientWidth - bounds.width) / 2 - bounds.x, y: 44 - bounds.y, zoom: 1 }, { duration: 0 }).then(result => { setZoom(1); saveViewport(); return result })
  }, [saveViewport])

  const focusEntry = useCallback(() => {
    const flow = flowRef.current
    const canvas = canvasRef.current
    if (!flow || !canvas) return Promise.resolve(false)
    const items = flow.getNodes()
    const visibleEntries = items.filter(node => entryIdsRef.current.has(node.id))
    if (readingNodeIdsRef.current && !visibleEntries.length) {
      const sceneEntries = sceneNodesRef.current.filter(node => entryIdsRef.current.has(node.id))
      const fallback = sceneEntries.length ? sceneEntries : sceneNodesRef.current.slice(0, 1)
      if (!fallback.length) return Promise.resolve(false)
      const sorted = fallback.slice().sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
      const primaryId = sorted[0].id
      completeViewport.current = null
      pendingViewport.current = null
      pendingFocus.current = sorted.map(node => node.id)
      pendingElementFocus.current = `.react-flow__node[data-id="${CSS.escape(primaryId)}"]`
      layoutReady.current = false
      canvas.removeAttribute('data-viewport-ready')
      if (readingScopeKey) savedReadingScopes.delete(readingScopeKey)
      setReadingNodeIds(null)
      setSelection([{ kind: 'node', id: primaryId }])
      onSelectIntent?.()
      return Promise.resolve(true)
    }
    const pool = (visibleEntries.length ? visibleEntries : items.slice(0, 1))
      .slice().sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    if (!pool.length) return Promise.resolve(false)
    const primary = pool[0]
    const focusPrimary = () => {
      canvasRef.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(primary.id)}"]`)?.focus({ preventScroll: true })
    }
    focusPrimary()
    setSelection([{ kind: 'node', id: primary.id }])
    onSelectIntent?.()
    const bounds = flow.getNodesBounds(pool)
    const targetZoom = Math.max(0.75, Math.min(1, (canvas.clientWidth - 64) / Math.max(bounds.width, 1)))
    return flow.setViewport({
      x: (canvas.clientWidth - bounds.width * targetZoom) / 2 - bounds.x * targetZoom,
      y: 48 - bounds.y * targetZoom,
      zoom: targetZoom,
    }, { duration: 0 }).then(result => {
      setZoom(targetZoom)
      saveViewport()
      requestAnimationFrame(focusPrimary)
      return result
    })
  }, [saveViewport, setSelection, onSelectIntent, readingScopeKey])

  const fitCompleteGraph = useCallback(() => {
    const flow = flowRef.current, canvas = canvasRef.current
    if (!flow || !canvas) return Promise.resolve(false)
    const bounds = graphBounds(layoutRef.current.nodes, layoutRef.current.edges)
    if (!bounds.width || !bounds.height) return Promise.resolve(false)
    const nextZoom = Math.max(.05, Math.min(.9, (canvas.clientWidth - 48) / bounds.width, (canvas.clientHeight - 88) / bounds.height))
    return flow.setViewport({ x: (canvas.clientWidth - bounds.width * nextZoom) / 2 - bounds.x * nextZoom,
      y: (canvas.clientHeight - 40 - bounds.height * nextZoom) / 2 - bounds.y * nextZoom, zoom: nextZoom }, { duration: 0 }).then(result => { setZoom(nextZoom); saveViewport(); return result })
  }, [saveViewport])

  const resetZoom = useCallback(() => {
    const flow = flowRef.current
    const canvas = canvasRef.current
    if (!flow || !canvas) return
    const current = flow.getViewport()
    const cx = canvas.clientWidth / 2
    const cy = canvas.clientHeight / 2
    const ratio = 1 / current.zoom
    const x = cx - (cx - current.x) * ratio
    const y = cy - (cy - current.y) * ratio
    void flow.setViewport({ x, y, zoom: 1 }, { duration: 0 }).then(() => { setZoom(1); saveViewport() })
  }, [saveViewport])

  const updateLayout = useCallback(() => {
    const flow = flowRef.current
    const canvas = canvasRef.current
    if (!flow || !canvas || layoutPendingRef.current) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (!width || !height) return
    const items = flow.getNodes()
    if (!layoutReady.current) {
      if (items.some(node => !node.measured?.width || !node.measured?.height)) return
      if (items.length !== displayedIds.current.size || items.some(node => !displayedIds.current.has(node.id))) return
      layoutReady.current = true
      canvasSize.current = { width, height }
      const markReady = () => {
        requestAnimationFrame(() => {
          if (!canvasRef.current) return
          canvas.dataset.viewportReady = 'true'
          setZoom(flow.getViewport().zoom)
          saveViewport()
          if (pendingElementFocus.current) {
            const selector = pendingElementFocus.current
            pendingElementFocus.current = null
            canvas.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
          }
        })
      }
      if (!items.length) { markReady(); return }
      if (pendingViewport.current) {
        const saved = pendingViewport.current
        pendingViewport.current = null
        void flow.setViewport({ ...saved.viewport, x: saved.viewport.x + (width - saved.width) / 2 }, { duration: 0 }).then(markReady)
        return
      }
      if (readingNodeIdsRef.current) {
        const targets = pendingFocus.current ? items.filter(node => pendingFocus.current!.includes(node.id)) : items
        const bounds = flow.getNodesBounds(targets.length ? targets : items)
        const nextZoom = Math.max(.75, Math.min(.9, (width - 48) / bounds.width))
        void flow.setViewport({ x: (width - bounds.width * nextZoom) / 2 - bounds.x * nextZoom, y: 128 - bounds.y * nextZoom, zoom: nextZoom }, { duration: 0 }).then(markReady)
        pendingFocus.current = null
        return
      }
      if (pendingFocus.current) {
        const focused = window.matchMedia('(max-width: 900px)').matches
          ? focusReading(pendingFocus.current)
          : flow.fitView({ nodes: pendingFocus.current.map(id => ({ id })), padding: 0.2, maxZoom: 0.9, duration: 0 })
        void focused.then(markReady)
        pendingFocus.current = null
        return
      }
      const saved = savedViewportKey ? savedViewports.get(savedViewportKey) : undefined
      if (saved) {
        void flow.setViewport({ ...saved.viewport, x: saved.viewport.x + (width - saved.width) / 2 }, { duration: 0 }).then(markReady)
        return
      }
      if (window.matchMedia('(max-width: 900px)').matches) {
        void focusReading([]).then(markReady)
        return
      }
      const bounds = graphBounds(layoutRef.current.nodes, layoutRef.current.edges)
      const nextZoom = Math.max(0.05, Math.min(0.88, (width - 64) / bounds.width))
      void flow.setViewport({ x: Math.max(32, (width - bounds.width * nextZoom) / 2) - bounds.x * nextZoom, y: 44 - bounds.y * nextZoom, zoom: nextZoom }, { duration: 0 }).then(markReady)
      return
    }
    const previous = canvasSize.current
    if (previous.width === width && previous.height === height) return
    canvasSize.current = { width, height }
    const viewport = flow.getViewport()
    let x = viewport.x + (width - previous.width) / 2
    let y = viewport.y
    const selectedIds = new Set(selectionRef.current.flatMap(target => {
      if (target.kind === 'node') return [target.id]
      if (target.kind === 'edge') {
        const edge = flow.getEdge(target.id)
        return edge ? [edge.source, edge.target] : []
      }
      return []
    }))
    const anchor = items.find(node => {
      if (!selectedIds.has(node.id)) return false
      const rect = flow.getNodesBounds([node])
      const left = viewport.x + rect.x * viewport.zoom
      const top = viewport.y + rect.y * viewport.zoom
      return left < previous.width && left + rect.width * viewport.zoom > 0 && top < previous.height && top + rect.height * viewport.zoom > 0
    })
    if (anchor) {
      const rect = flow.getNodesBounds([anchor])
      const nodeWidth = rect.width * viewport.zoom
      const nodeHeight = rect.height * viewport.zoom
      if (nodeWidth <= width - 48) {
        x = Math.max(24 - rect.x * viewport.zoom, Math.min(x, width - 24 - (rect.x + rect.width) * viewport.zoom))
      }
      if (nodeHeight <= height - 48 && height < previous.height) {
        y = Math.max(24 - rect.y * viewport.zoom, Math.min(y, height - 24 - (rect.y + rect.height) * viewport.zoom))
      }
    }
    void flow.setViewport({ x, y, zoom: viewport.zoom }, { duration: 0 }).then(saveViewport)
  }, [savedViewportKey, saveViewport, focusReading])

  const scheduleLayout = useCallback(() => {
    cancelAnimationFrame(layoutFrame.current)
    layoutFrame.current = requestAnimationFrame(updateLayout)
  }, [updateLayout])

  useEffect(() => {
    if (layoutPending) {
      if (layoutReady.current && flowRef.current && canvasRef.current && !pendingViewport.current) {
        pendingViewport.current = { viewport: flowRef.current.getViewport(), width: canvasRef.current.clientWidth }
      }
      layoutReady.current = false
      canvasRef.current?.removeAttribute('data-viewport-ready')
    }
    scheduleLayout()
  }, [layoutPending, layout, scheduleLayout])

  useEffect(() => {
    layoutReady.current = false
    if (canvasRef.current) delete canvasRef.current.dataset.viewportReady
    scheduleLayout()
  }, [savedViewportKey, sceneId, scheduleLayout])

  const readingKey = readingNodeIds?.join('\u0000') ?? ''
  useEffect(() => {
    layoutReady.current = false
    if (canvasRef.current) delete canvasRef.current.dataset.viewportReady
    scheduleLayout()
  }, [readingKey, scheduleLayout])

  const focusRelated = useCallback((targets: Target[]) => {
    const ids = relatedNodeIds(sceneNodes, sceneEdges, targets)
    if (!ids.length) return
    if (!readingNodeIdsRef.current && flowRef.current && canvasRef.current) {
      completeViewport.current = { viewport: flowRef.current.getViewport(), width: canvasRef.current.clientWidth }
    }
    layoutReady.current = false
    canvasRef.current?.removeAttribute('data-viewport-ready')
    pendingElementFocus.current = '.canvas-focus-heading button'
    pendingFocus.current = targets.flatMap(target => {
      if (target.kind === 'node') return [target.id]
      const edge = target.kind === 'edge' ? graphIndex.edgesById.get(target.id) : undefined
      return edge ? [edge.source, edge.target] : []
    })
    if (readingScopeKey) {
      savedReadingScopes.delete(readingScopeKey)
      savedReadingScopes.set(readingScopeKey, ids)
      if (savedReadingScopes.size > 200) savedReadingScopes.delete(savedReadingScopes.keys().next().value!)
    }
    setReadingNodeIds(ids)
  }, [sceneNodes, sceneEdges, graphIndex, readingScopeKey])
  const showCompleteGraph = useCallback(() => {
    pendingViewport.current = completeViewport.current
    completeViewport.current = null
    pendingFocus.current = null
    layoutReady.current = false
    canvasRef.current?.removeAttribute('data-viewport-ready')
    pendingElementFocus.current = '.focus-related, .reading-view-control'
    if (readingScopeKey) savedReadingScopes.delete(readingScopeKey)
    setReadingNodeIds(null)
  }, [readingScopeKey])
  const externalFocusKey = focusTargets?.map(keyOf).sort().join('\u0000')
  const previousExternalFocus = useRef(externalFocusKey)
  useEffect(() => {
    if (externalFocusKey === previousExternalFocus.current) return
    previousExternalFocus.current = externalFocusKey
    if (focusTargets === undefined) return
    if (focusTargets.length) focusRelated(focusTargets)
    else showCompleteGraph()
  }, [externalFocusKey, focusRelated, showCompleteGraph, focusTargets])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new ResizeObserver(scheduleLayout)
    observer.observe(canvas)
    scheduleLayout()
    return () => { observer.disconnect(); cancelAnimationFrame(layoutFrame.current) }
  }, [scheduleLayout])

  useEffect(() => {
    if (!layoutReady.current) scheduleLayout()
  }, [nodes, scheduleLayout])

  const openComposer = useCallback((targets: Target[], point?: Point) => {
    if (readOnly) return
    setSelection(targets)
    onOpenComposer(targets, point)
  }, [readOnly, setSelection, onOpenComposer])

  const commentActions = useRef({ onOpenThread, onOpenInspection })
  commentActions.current = { onOpenThread, onOpenInspection }
  const openNodeComment = useCallback((target: Target, point: Point) => {
    const latest = commentIndex.latest.get(keyOf(target))
    if (latest) commentActions.current.onOpenThread(latest, point, target)
    else commentActions.current.onOpenInspection([target], point, 'comments')
  }, [commentIndex])
  const openNodeCode = useCallback((target: Target) => {
    commentActions.current.onOpenInspection([target], undefined, 'code')
  }, [])

  const openContextComment = useCallback((target: Target, point: Point) => {
    if (readOnly) openNodeComment(target, point)
    else openComposer([target], point)
  }, [readOnly, openNodeComment, openComposer])

  const onPortsReady = useCallback((nodes: FlowNode[]) => {
    setReadyHandles(previous => {
      let next = previous
      for (const node of nodes) {
        const prior = previous.get(node.id)
        const handles = node.data.layout.ports.map(port => port.id)
        if (handles.every(handle => prior?.has(handle))) continue
        if (next === previous) next = new Map(previous)
        next.set(node.id, new Set([...(prior ?? []), ...handles]))
      }
      return next
    })
  }, [])

  useEffect(() => {
    if (!computedLayout) { setNodes([]); setEdges([]); return }
    const selected = new Set(selectionRef.current.map(keyOf))
    setNodes(previous => {
      const prior = new Map(previous.map(node => [node.id, node]))
      return displayedNodes.map(item => {
        const key = `node:${item.id}`
        const change = targetChanges.get(key)
        const placed = layout.nodes.get(item.id)!
        const ports = new Map(prior.get(item.id)?.data.layout.ports.map(port => [port.id, port]))
        placed.ports.forEach(port => ports.set(port.id, port))
        return {
          ...prior.get(item.id),
          id: item.id, type: 'review', position: layout.nodes.get(item.id)!.position,
          ariaLabel: change ? t('{title}，{change}', { title: item.title, change: t(changeLabels[change]) }) : item.title,
          domAttributes: { 'aria-roledescription': t('节点') },
          selected: selected.has(key),
          data: {
            item,
            count: commentIndex.counts.get(key) ?? 0,
            commentStatus: commentIndex.statusByTarget.get(key),
            change,
            isEntry: entryIds.has(item.id),
            showNodeCode,
            layout: { ...placed, ports: [...ports.values()] },
            onComment: openNodeComment,
            onOpenCode: openNodeCode,
          },
        }
      })
    })
    setEdges(displayedEdges.map(item => {
      const key = `edge:${item.id}`
      const change = targetChanges.get(key)
      const route = layout.edges.get(item.id)!
      return {
        id: item.id, source: item.source, target: item.target,
        sourceHandle: route.sourceHandle, targetHandle: route.targetHandle,
        data: { route, status: change ? changeLabels[change] : undefined, hasComment: commentIndex.counts.has(key) },
        label: item.label,
        type: 'review', ariaLabel: t(change ? '{title}：{label}，{change}' : '{title}：{label}', {
          title: graphIndex.nodesById.get(item.source)?.title ?? t('已移除节点 · {id}', { id: item.source }),
          label: item.label, change: change ? t(changeLabels[change]) : '',
        }),
        domAttributes: { 'aria-roledescription': t('连线') },
        selected: selected.has(key),
        className: [change ? `revision-${change}` : '', route.kind ? `route-${route.kind}` : ''].filter(Boolean).join(' ') || undefined,
        style: change ? { stroke: changeColors[change] } : undefined,
        markerEnd: { type: MarkerType.ArrowClosed, ...(change ? { color: changeColors[change] } : {}) }, interactionWidth: 28,
      }
    }))
  }, [displayedNodes, displayedEdges, layout, graphIndex, commentIndex, targetChanges, entryIds, showNodeCode, readOnly, setNodes, setEdges, openNodeComment, openNodeCode, t, locale])

  useEffect(() => {
    const selected = new Set(selection.map(keyOf))
    setNodes(items => {
      const next = items.map(node => !!node.selected === selected.has(`node:${node.id}`) ? node : { ...node, selected: selected.has(`node:${node.id}`) })
      return next.some((node, index) => node !== items[index]) ? next : items
    })
    setEdges(items => {
      const next = items.map(edge => !!edge.selected === selected.has(`edge:${edge.id}`) ? edge : { ...edge, selected: selected.has(`edge:${edge.id}`) })
      return next.some((edge, index) => edge !== items[index]) ? next : items
    })
  }, [selection, setNodes, setEdges])

  const focusedNodes = useMemo(() => new Set(selection.filter(target => target.kind === 'node').map(target => target.id)), [selection])
  const focusedEdges = useMemo(() => new Set(selection.filter(target => target.kind === 'edge').map(target => target.id)), [selection])
  const hasFocus = focusedNodes.size > 0 || focusedEdges.size > 0

  const connectedNodeIds = useMemo(() => {
    if (!hasFocus) return null
    const set = new Set<string>(focusedNodes)
    for (const edge of displayedEdges) {
      if (focusedEdges.has(edge.id) || focusedNodes.has(edge.source) || focusedNodes.has(edge.target)) {
        set.add(edge.source)
        set.add(edge.target)
      }
    }
    return set
  }, [hasFocus, focusedNodes, focusedEdges, displayedEdges])

  const styledNodes = useMemo(() => {
    if (!connectedNodeIds) return nodes
    return nodes.map(node => {
      const unrelated = !connectedNodeIds.has(node.id)
      const nextClass = unrelated ? 'is-unrelated' : undefined
      return node.className === nextClass ? node : { ...node, className: nextClass }
    })
  }, [nodes, connectedNodeIds])

  const visibleEdges = useMemo(() => edges.filter(edge => readyHandles.get(edge.source)?.has(edge.sourceHandle!)
    && readyHandles.get(edge.target)?.has(edge.targetHandle!)).map(edge => {
    const relation: FlowRelation | undefined = focusedEdges.has(edge.id) ? 'selected'
      : focusedNodes.has(edge.source) ? 'outgoing' : focusedNodes.has(edge.target) ? 'incoming' : undefined
    return {
      ...edge,
      className: `${edge.className ?? ''}${relation ? ` is-related flow-${relation}` : hasFocus ? ' is-unrelated' : ''}`,
      zIndex: relation ? 2 : 0,
      data: { ...edge.data!, relation, pulse: flowPulse },
      ...(relation ? { style: { ...edge.style, stroke: relationColors[relation] }, markerEnd: { type: MarkerType.ArrowClosed, color: relationColors[relation] } } : {}),
    }
  }), [edges, readyHandles, focusedNodes, focusedEdges, hasFocus, flowPulse])

  const onNodesChange = useCallback((nodeChanges: NodeChange<FlowNode>[]) => {
    applyNodeChanges(nodeChanges)
    const dimensions = nodeChanges.filter(change => change.type === 'dimensions' && change.dimensions)
    if (!dimensions.length) return
    setNodeSizes(previous => {
      const next = new Map(previous)
      let changed = false
      for (const change of dimensions) {
        if (change.type !== 'dimensions' || !change.dimensions) continue
        const prior = previous.get(change.id)
        if (prior?.width === change.dimensions.width && prior?.height === change.dimensions.height) continue
        next.set(change.id, change.dimensions)
        changed = true
      }
      return changed ? next : previous
    })
  }, [applyNodeChanges])

  const onEdgesChange = useCallback((edgeChanges: EdgeChange<FlowEdge>[]) => {
    applyEdgeChanges(marqueeRef.current
      ? edgeChanges.filter(change => change.type !== 'select' || !change.selected)
      : edgeChanges)
  }, [applyEdgeChanges])

  const onSelectionChange = useCallback(({ nodes: selectedNodes, edges: selectedEdges }: OnSelectionChangeParams) => {
    if (!layoutReady.current) return
    const next: Target[] = [
      ...selectionRef.current.filter(target => readingNodeIdsRef.current && (target.kind === 'node'
        ? !readingNodeIdsRef.current.includes(target.id)
        : target.kind === 'edge' && !selectedEdges.some(edge => edge.id === target.id) && !flowRef.current?.getEdge(target.id))),
      ...selectedNodes.map(node => ({ kind: 'node' as const, id: node.id })),
      ...selectedEdges.map(edge => ({ kind: 'edge' as const, id: edge.id })),
    ]
    if (JSON.stringify(next.map(keyOf).sort()) !== JSON.stringify(selectionRef.current.map(keyOf).sort())) setSelection(next)
  }, [setSelection])

  const getTargetRect = useCallback((targets: Target[]) => {
    const canvas = canvasRef.current
    if (!canvas) return null
    if (targets.some(target => target.kind === 'scene' || target.kind === 'review')) return canvas.getBoundingClientRect()
    const rects = targets.flatMap(target => {
      const selector = `.react-flow__${target.kind}[data-id="${CSS.escape(target.id)}"]`
      const element = canvas.querySelector(selector)
      return element ? [element.getBoundingClientRect()] : []
    })
    if (!rects.length) return null
    return {
      left: Math.min(...rects.map(rect => rect.left)), right: Math.max(...rects.map(rect => rect.right)),
      top: Math.min(...rects.map(rect => rect.top)), bottom: Math.max(...rects.map(rect => rect.bottom)),
    }
  }, [])

  useImperativeHandle(ref, () => ({
    getCanvasRect: () => canvasRef.current?.getBoundingClientRect() ?? null,
    getTargetRect,
    focusRelated,
    fitGraph: () => { void fitCompleteGraph() },
    readingView: () => { void focusReading() },
    focusEntry: () => { void focusEntry() },
    zoomIn: () => { void flowRef.current?.zoomIn({ duration: 0 }).then(() => { setZoom(flowRef.current?.getViewport().zoom ?? zoom); saveViewport() }) },
    zoomOut: () => { void flowRef.current?.zoomOut({ duration: 0 }).then(() => { setZoom(flowRef.current?.getViewport().zoom ?? zoom); saveViewport() }) },
    revealTargets: (targets, bottom) => {
      const rect = getTargetRect(targets)
      const canvas = canvasRef.current?.getBoundingClientRect()
      const flow = flowRef.current
      if (!rect || !canvas || !flow || !layoutReady.current) return
      const actions = canvasRef.current?.querySelector('.canvas-selection-actions')?.getBoundingClientRect()
      const top = Math.max(canvas.top, actions?.height ? actions.bottom : canvas.top) + 12
      const dy = rect.top < top ? top - rect.top : rect.bottom > bottom - 12 ? Math.max(top - rect.top, bottom - 12 - rect.bottom) : 0
      if (dy) { const viewport = flow.getViewport(); void flow.setViewport({ ...viewport, y: viewport.y + dy }, { duration: 0 }).then(saveViewport) }
    },
    focusTargets: targets => {
      const nodeIds = new Set<string>()
      if (targets.some(target => target.kind === 'scene' || target.kind === 'review')) {
        sceneNodes.forEach(node => nodeIds.add(node.id))
      } else {
        targets.forEach(target => {
          if (graphIndex.targetScenes.get(keyOf(target)) !== sceneId) return
          if (target.kind === 'node') nodeIds.add(target.id)
          if (target.kind === 'edge') {
            const edge = graphIndex.edgesById.get(target.id)
            if (edge) { nodeIds.add(edge.source); nodeIds.add(edge.target) }
          }
        })
      }
      if (nodeIds.size) {
        if (readingNodeIdsRef.current && [...nodeIds].some(id => !readingNodeIdsRef.current!.includes(id))) {
          layoutReady.current = false
          canvasRef.current?.removeAttribute('data-viewport-ready')
          pendingFocus.current = [...nodeIds]
          setReadingNodeIds(current => [...new Set([...(current ?? []), ...nodeIds])])
          return
        }
        if (layoutReady.current) {
          if (window.matchMedia('(max-width: 900px)').matches) void focusReading([...nodeIds])
          else void flowRef.current?.fitView({ nodes: [...nodeIds].map(id => ({ id })), padding: 0.24, maxZoom: 0.92, duration: 0 })
        }
        else { pendingFocus.current = [...nodeIds]; scheduleLayout() }
      }
    },
  }), [graphIndex, sceneId, sceneNodes, scheduleLayout, focusReading, focusEntry, fitCompleteGraph, getTargetRect, saveViewport, focusRelated, zoom])

  const zoomPercent = `${Math.round(zoom * 100)}%`

  return <div ref={canvasRef} className={`canvas${readOnly ? ' is-readonly' : ''}`} aria-label={t('业务流程画布')} aria-busy={layoutPending || undefined} data-readonly={readOnly || undefined} data-reading-focus={readingNodeIds ? 'related' : undefined} onPointerCancelCapture={() => { marqueeRef.current = false }}
    onTouchStartCapture={event => {
      if (!(event.target as Element).closest('.react-flow__edge, .node-comment-button, .node-code-foot')) return
      const pane = canvasRef.current?.querySelector('.react-flow__pane')
      if (!pane) return
      const start = new TouchEvent('touchstart', {
        bubbles: true, cancelable: true,
        ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
        touches: Array.from(event.nativeEvent.touches), targetTouches: Array.from(event.nativeEvent.targetTouches), changedTouches: Array.from(event.nativeEvent.changedTouches),
      })
      event.stopPropagation()
      pane.dispatchEvent(start)
    }}
    onKeyDownCapture={event => { if ((event.key === 'Enter' || event.key === ' ') && (event.target as Element).matches('.react-flow__node, .react-flow__edge')) onSelectIntent?.() }}>
    <ReactFlow<FlowNode, FlowEdge> nodes={styledNodes} edges={visibleEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} colorMode="system"
      proOptions={{ hideAttribution: true }}
      onInit={instance => { flowRef.current = instance; scheduleLayout() }} onMove={(_, viewport) => { setZoom(viewport.zoom); saveViewport(); onViewportChange?.() }}
      onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onSelectionChange={onSelectionChange}
      onNodeClick={(event, node) => {
        if ((event.target as Element).closest('button')) return
        onSelectIntent?.()
        if (!event.shiftKey && !event.metaKey && !event.ctrlKey) onNodeActivate?.({ kind: 'node', id: node.id })
      }}
      onEdgeClick={() => onSelectIntent?.()}
      onNodeMouseEnter={(_, node) => { if (node.selected) onHoverIntent?.() }}
      onSelectionStart={() => { marqueeRef.current = true }} onSelectionEnd={() => { marqueeRef.current = false }}
      onNodeContextMenu={(event, node) => { event.preventDefault(); openContextComment({ kind: 'node', id: node.id }, { x: event.clientX, y: event.clientY }) }}
      onEdgeContextMenu={(event, edge) => { event.preventDefault(); openContextComment({ kind: 'edge', id: edge.id }, { x: event.clientX, y: event.clientY }) }}
      onEdgeDoubleClick={(event, edge) => openContextComment({ kind: 'edge', id: edge.id }, { x: event.clientX, y: event.clientY })}
      nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} deleteKeyCode={null}
      selectionOnDrag={mode === 'select'} selectionKeyCode={null} selectionMode={SelectionMode.Partial}
      panOnDrag={mode === 'pan' ? [0, 1, 2] : [1, 2]} multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
      panOnScroll zoomOnScroll={false} zoomActivationKeyCode={['Control', 'Meta']}
      defaultViewport={{ x: 36, y: 44, zoom: 0.85 }} minZoom={0.05} maxZoom={1.6}
      ariaLabelConfig={readingNodeIds ? { ...graphAriaLabels, 'controls.fitView.ariaLabel': t('显示关联流程总览') } : graphAriaLabels}>
      <NodeMeasurements nodes={nodes} onReady={onPortsReady} />
      <Background gap={22} size={1} />
      {showMinimap && <MiniMap className="canvas-minimap" pannable zoomable maskColor="var(--color-selection)" nodeColor={node => (node.data as FlowNode['data'])?.isEntry ? 'var(--color-accent)' : 'var(--color-control-border)'} />}
    </ReactFlow>

    {/* Floating Bottom Canvas Island */}
    <div className="canvas-island" role="toolbar" aria-label={t('流程图控制')} data-keep-composer>
      <div className="island-group canvas-mode-switch" role="group" aria-label={t('画布操作模式')}>
        <button type="button" className={`island-btn ${mode === 'pan' ? 'active' : ''}`} {...shortcutProps('panMode', t('浏览'))} aria-label={t('浏览')} aria-pressed={mode === 'pan'} onClick={() => onModeChange('pan')}><Hand size={14} aria-hidden="true" /><span className="island-label">{t('浏览')}</span></button>
        <button type="button" className={`island-btn island-select-btn ${mode === 'select' ? 'active' : ''}`} {...shortcutProps('selectMode', t('框选'))} aria-label={t('框选')} aria-pressed={mode === 'select'} onClick={() => onModeChange('select')}><Scan size={14} aria-hidden="true" /><span className="island-label">{t('框选')}</span></button>
      </div>
      <span className="island-sep" aria-hidden="true" />
      <div className="island-group" role="group" aria-label={t('流程图控制')}>
        <button type="button" className="island-btn icon-only react-flow__controls-zoomout" {...shortcutProps('zoomOut', t('缩小流程'))} aria-label={t('缩小流程')} disabled={zoom <= 0.05} onClick={() => { void flowRef.current?.zoomOut({ duration: 0 }).then(() => { setZoom(flowRef.current?.getViewport().zoom ?? zoom); saveViewport() }) }}><Minus size={14} aria-hidden="true" /></button>
        <button type="button" className="island-btn island-zoom" aria-label={t('重置缩放至 100%')} title={t('重置缩放至 100%')} onClick={resetZoom}>{zoomPercent}</button>
        <button type="button" className="island-btn icon-only react-flow__controls-zoomin" {...shortcutProps('zoomIn', t('放大流程'))} aria-label={t('放大流程')} disabled={zoom >= 1.6} onClick={() => { void flowRef.current?.zoomIn({ duration: 0 }).then(() => { setZoom(flowRef.current?.getViewport().zoom ?? zoom); saveViewport() }) }}><Plus size={14} aria-hidden="true" /></button>
      </div>
      <span className="island-sep" aria-hidden="true" />
      <div className="island-group">
        <button type="button" className="island-btn island-entry-btn" {...shortcutProps('locateEntry', t('回到流程起点'))} aria-label={t('回到流程起点')} onClick={() => void focusEntry()}><Play size={12} fill="currentColor" aria-hidden="true" /><span className="island-label">{t('起点')}</span></button>
        <button type="button" className="island-btn react-flow__controls-fitview" {...shortcutProps('fitGraph', t(readingNodeIds ? '显示关联流程总览' : '显示完整流程'))} aria-label={t(readingNodeIds ? '显示关联流程总览' : '显示完整流程')} onClick={() => void fitCompleteGraph()}><Focus size={14} aria-hidden="true" /><span className="island-label">{t('适应')}</span></button>
        <button type="button" className="island-btn reading-view-control" {...shortcutProps('readingView', t('恢复阅读视图'))} aria-label={t('恢复阅读视图')} onClick={() => void focusReading()}><BookOpen size={14} aria-hidden="true" /><span className="island-label">{t('阅读')}</span></button>
      </div>
      <span className="island-sep" aria-hidden="true" />
      <div className="island-group">
        {onToggleFocus && !focusMode && <button type="button" className="island-btn icon-only focus-toggle" {...shortcutProps('focusCanvas', t('专注画布'))} aria-label={t('专注画布')} aria-pressed={false} onClick={onToggleFocus}><Maximize2 size={14} aria-hidden="true" /></button>}
        <button type="button" className={`island-btn icon-only island-hide-sm${showMinimap ? ' active' : ''}`} aria-label={t('收起或展开缩略图')} aria-pressed={showMinimap} title={t('缩略图')} onClick={onToggleMinimap}><MapIcon size={14} aria-hidden="true" /></button>
        <GraphLegend />
      </div>
    </div>

    {readingNodeIds && <div className="canvas-focus-controls" data-keep-composer>
      <div className="canvas-focus-heading"><button className="button" onClick={showCompleteGraph}>{t('返回完整图')}</button><span>{t('关联流程 · {count}/{total} 个步骤', { count: displayedNodes.length, total: sceneNodes.length })}</span></div>
      {!displayedNodes.length && <p className="canvas-focus-empty">{t('当前版本中没有这个范围的步骤。')}</p>}
      {!!boundaryEdges.length && <details className="canvas-boundary-connections"><summary className="button">{t('跨范围连接（{count}）', { count: boundaryEdges.length })}</summary><div className="canvas-boundary-list">
        {boundaryEdges.map(edge => <article key={edge.id} data-edge-id={edge.id}>
          <strong>{edge.label || t('继续')}</strong><p>{graphIndex.nodesById.get(edge.source)?.title} → {graphIndex.nodesById.get(edge.target)?.title}</p>
          {edge.detail && <p>{edge.detail}</p>}
          <div className="tool-group"><button className="button" aria-label={t('展开并定位连接：{label}', { label: edge.label || edge.id })} onClick={() => {
            layoutReady.current = false
            canvasRef.current?.removeAttribute('data-viewport-ready')
            pendingElementFocus.current = `.react-flow__edge[data-id="${CSS.escape(edge.id)}"]`
            pendingFocus.current = [edge.source, edge.target]
            const ids = [...new Set([...(readingNodeIdsRef.current ?? []), edge.source, edge.target])]
            if (readingScopeKey) {
              const shared = savedReadingScopes.get(readingScopeKey) ?? []
              savedReadingScopes.delete(readingScopeKey)
              savedReadingScopes.set(readingScopeKey, [...new Set([...shared, ...ids])])
              if (savedReadingScopes.size > 200) savedReadingScopes.delete(savedReadingScopes.keys().next().value!)
            }
            setReadingNodeIds(ids)
            setSelection([{ kind: 'edge', id: edge.id }])
            onSelectIntent?.()
          }}>{t('展开并定位')}</button>
          {(!readOnly || commentIndex.counts.has(`edge:${edge.id}`)) && <button className="button" aria-label={t('批注连接：{label}', { label: edge.label || edge.id })} onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect()
            openNodeComment({ kind: 'edge', id: edge.id }, { x: rect.right, y: rect.bottom })
          }}>{t('批注')}</button>}</div>
        </article>)}
      </div></details>}
    </div>}

    {!!selection.length && <div className={`canvas-selection-actions${selection.length === 1 && selection[0].kind === 'node' ? ' is-single-node' : ''}`}>
      <span className="selection-pill-count selection-count">{t('已选 {count} 项', { count: selection.length })}</span>
      {(selection.length > 1 || selection[0].kind === 'edge') && <button className="button" data-keep-composer {...shortcutProps('showDetails', t('查看详情'))} onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        onOpenInspection(selection, { x: rect.left, y: rect.bottom })
      }}><Info size={14} />{t('查看详情')}</button>}
      {!readingNodeIds && <button className="button focus-related" data-keep-composer onClick={() => focusRelated(selection)}><Focus size={14} />{t('聚焦关联流程')}</button>}
      {!readOnly && (selection.length > 1 || selection.some(target => target.kind === 'edge')) && <button className="button primary" {...shortcutProps('addComment', t('批注所选（{count}）', { count: selection.length }))} onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        openComposer(selection, { x: rect.left, y: rect.bottom })
      }}><MessageSquare size={14} />{t('批注所选（{count}）', { count: selection.length })}</button>}
      <button className="button icon-button clear-selection" aria-label={t('清除选择')} title={t('清除选择')} onClick={() => setSelection([])}><X size={14} /></button>
    </div>}

    {!!multiObjectComments.length && <nav className="canvas-comment-index" aria-label={t('多目标批注')}>
      {multiObjectComments.map(comment => <button key={comment.id} className={`button status-${comment.status}`}
        aria-label={t('批注 {number}，涉及 {count} 项', { number: commentNumbers.get(comment.id)!, count: comment.targets.length })}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect()
          onOpenThread(comment.id, { x: rect.right, y: rect.bottom })
        }}><MessageSquare size={13} />{t('#{number} · {count} 项', { number: commentNumbers.get(comment.id)!, count: comment.targets.length })}</button>)}
    </nav>}
  </div>
}))

export default GraphCanvas
