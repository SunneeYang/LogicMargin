import { Diamond, Flag, Info, LogOut, Play, Square } from 'lucide-react'
import { useI18n } from './i18n.ts'

export default function GraphLegend() {
  const { t } = useI18n()

  return <details className="canvas-legend" data-keep-composer onKeyDown={event => {
    if (event.key === 'Escape') {
      event.currentTarget.open = false
      event.stopPropagation()
      event.currentTarget.querySelector<HTMLElement>(':scope > summary')?.focus()
    }
  }}>
    <summary className="island-btn" aria-label={t('图例')} title={t('图例')}><Info size={14} aria-hidden="true" /><span className="island-label">{t('图例')}</span></summary>
    <div className="canvas-legend-panel" aria-label={t('流程图图例')}>
      <h3>{t('节点类型')}</h3>
      <dl>
        <div><dt><span className="legend-entry-chip"><Play size={9} fill="currentColor" aria-hidden="true" />{t('起点')}</span></dt><dd>{t('流程起始步骤')}</dd></div>
        <div><dt><Square size={13} className="legend-kind-action" aria-hidden="true" />{t('操作')}</dt><dd>{t('执行一个步骤')}</dd></div>
        <div><dt><Diamond size={13} className="legend-kind-decision" aria-hidden="true" />{t('判断')}</dt><dd>{t('按条件选择分支')}</dd></div>
        <div><dt><Flag size={13} className="legend-kind-result" aria-hidden="true" />{t('结果')}</dt><dd>{t('正常完成或产出')}</dd></div>
        <div><dt><LogOut size={13} className="legend-kind-failure" aria-hidden="true" />{t('失败出口')}</dt><dd>{t('拒绝、中断或异常')}</dd></div>
      </dl>
      <p>{t('入口节点标注「起点」徽章；点击底部工具岛「起点」按钮可随时一键回到起始步骤。')}</p>
      <h3>{t('连线与交叉')}</h3>
      <svg className="legend-crossing" viewBox="0 0 140 42" aria-hidden="true">
        <path d="M8 21H132" className="legend-wire" />
        <path d="M70 4V38" className="edge-crossing-gap" strokeWidth="8" />
        <path d="M70 4V38" className="legend-wire" />
      </svg>
      <p>{t('连线沿通道转折，外围虚线表示返回前序步骤，较细连线通向失败出口。留白交叉表示跨过、不连接。分支和汇合只发生在节点端口；箭头表示流向。')}</p>
      <p><span className="flow-key incoming">{t('前序 →')}</span>{t(' 流入选中节点；')}<span className="flow-key outgoing">{t('→ 后续')}</span>{t(' 从选中节点流出。关联连线使用强调色，流动光效沿箭头前进，其他条件保持可读。')}</p>
      <h3>{t('操作')}</h3>
      <p>{t('滚轮或触控板双指滑动可平移画布；按住 Ctrl / ⌘ 滚动，或双指捏合可缩放。也可拖动画布。点击选择步骤或连线，右键批注；按住 Shift / ⌘ 可多选，框选只选择节点。')}</p>
      <h3>{t('跨轮变化')}</h3>
      <div className="legend-revisions">
        <span className="badge revision-badge revision-added">{t('新增')}</span>
        <span className="badge revision-badge revision-changed">{t('已修改')}</span>
        <span className="badge revision-badge revision-removed">{t('已移除')}</span>
        <span className="badge revision-badge revision-evidence">{t('依据更新')}</span>
      </div>
      <p>{t('差异标在当前实现图；基线 B 保持原版。文字徽标不代表节点已通过评审。')}</p>
    </div>
  </details>
}
