import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Keyboard, Monitor, Moon, Palette, RefreshCw, Settings, Sun, X } from 'lucide-react'
import { useI18n } from './i18n.ts'
import ShortcutSettings from './ShortcutSettings.tsx'
import VersionSettings from './VersionSettings.tsx'
import { ariaShortcut, formatShortcut } from './shortcuts.ts'
import { useShortcutSettings } from './use-shortcuts.ts'
import './settings-dialog.css'

export type ColorMode = 'system' | 'light' | 'dark'
const modes: { value: ColorMode; label: string; desc: string }[] = [
  { value: 'system', label: '跟随系统', desc: '自动随操作系统明暗切换' },
  { value: 'light', label: '浅色', desc: '暖白校样纸面与森墨绿签批色' },
  { value: 'dark', label: '深色', desc: '深岩暗台表面与玉青绿高亮' },
]
const languages = [['zh-CN', '简体中文'], ['en', 'English']] as const
const tabs = [
  { id: 'interface', label: '界面', icon: Palette },
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'version', label: '版本与更新', icon: RefreshCw },
] as const
type SettingsTab = typeof tabs[number]['id']
const key = 'logic-margin:appearance'

export function readColorMode(): ColorMode {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    return value?.mode === 'light' || value?.mode === 'dark' ? value.mode : 'system'
  } catch { return 'system' }
}

export function resolveEffectiveMode(mode: ColorMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyColorMode(mode: ColorMode) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const next = resolveEffectiveMode(mode)
  const changed = root.dataset.mode !== undefined && root.dataset.mode !== next
  if (changed) root.classList.add('is-switching-mode')
  root.dataset.theme = 'paper'
  root.dataset.mode = next
  if (changed) {
    void root.offsetHeight
    root.classList.remove('is-switching-mode')
  }
}

const modeListeners = new Set<() => void>()
let currentMode: ColorMode = readColorMode()
applyColorMode(currentMode)

export function setGlobalColorMode(mode: ColorMode) {
  currentMode = mode
  applyColorMode(mode)
  try { localStorage.setItem(key, JSON.stringify({ theme: 'paper', mode })) }
  catch { /* Appearance stays usable when private browsing disables storage. */ }
  modeListeners.forEach(fn => fn())
}

export function toggleEffectiveColorMode() {
  const effective = resolveEffectiveMode(currentMode)
  setGlobalColorMode(effective === 'dark' ? 'light' : 'dark')
}

export default function AppearanceMenu({
  codeSplit,
  onCodeSplitChange,
  showMinimap,
  onShowMinimapChange,
  showNodeCode,
  onShowNodeCodeChange,
  onSaveServerPrefs,
  onLoadServerPrefs,
  open,
  onOpenChange,
}: {
  codeSplit: boolean
  onCodeSplitChange: (split: boolean) => void
  showMinimap: boolean
  onShowMinimapChange: (show: boolean) => void
  showNodeCode: boolean
  onShowNodeCodeChange: (show: boolean) => void
  onSaveServerPrefs?: () => Promise<string>
  onLoadServerPrefs?: () => Promise<string>
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t, locale, setLocale } = useI18n()
  const { bindings } = useShortcutSettings()
  const [mode, setMode] = useState<ColorMode>(currentMode)
  const [tab, setTab] = useState<SettingsTab>('interface')
  const [syncNotice, setSyncNotice] = useState('')
  const id = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const backdropPointer = useRef(false)

  useEffect(() => {
    const sync = () => setMode(currentMode)
    modeListeners.add(sync)
    return () => { modeListeners.delete(sync) }
  }, [])

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!open) {
      if (dialog.open) dialog.close()
      return
    }
    if (!dialog.open) dialog.showModal()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previousOverflow }
  }, [open])

  useLayoutEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)')
    const update = () => applyColorMode(mode)
    update()
    system.addEventListener('change', update)
    return () => system.removeEventListener('change', update)
  }, [mode])

  function changeMode(next: ColorMode) {
    setMode(next)
    setGlobalColorMode(next)
  }

  return <div className="workspace-menu appearance-menu" data-keep-composer>
    <button ref={triggerRef} type="button" className="button subtle icon-button settings-trigger" aria-label={t('设置')} title={bindings.settings ? `${t('设置')} · ${formatShortcut(bindings.settings)}` : t('设置')} aria-keyshortcuts={ariaShortcut(bindings.settings) || undefined} aria-haspopup="dialog" aria-expanded={open} aria-controls={`${id}-dialog`} onClick={() => onOpenChange(true)}><Settings size={16} /></button>
    {createPortal(<dialog ref={dialogRef} id={`${id}-dialog`} className="settings-dialog" aria-labelledby={`${id}-title`} aria-modal="true" data-keep-composer
      onKeyDown={event => {
        if (event.key !== 'Tab' || event.defaultPrevented) return
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]')].filter(item => item.tabIndex >= 0 && item.checkVisibility())
        const first = items[0], last = items.at(-1)
        if (event.shiftKey && document.activeElement === first || !event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          const next = event.shiftKey ? last : first
          next?.focus()
        }
      }}
      onCancel={event => { event.preventDefault(); onOpenChange(false) }}
      onClose={event => {
        if (event.currentTarget.open) return
        if (open) onOpenChange(false)
        triggerRef.current?.focus({ preventScroll: true })
      }}
      onPointerDown={event => { backdropPointer.current = event.target === event.currentTarget }}
      onPointerCancel={() => { backdropPointer.current = false }}
      onClick={event => {
        const startedOnBackdrop = backdropPointer.current
        backdropPointer.current = false
        if (!startedOnBackdrop || event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onOpenChange(false)
      }}>
      {open && <div className="appearance-panel">
        <header className="settings-header">
          <h2 id={`${id}-title`}>{t('设置')}</h2>
          <button type="button" className="button subtle icon-button settings-close" aria-label={t('关闭设置')} onClick={() => onOpenChange(false)} autoFocus><X size={17} /></button>
        </header>
        <div className="settings-shell">
          <div className="settings-tabs" role="tablist" aria-label={t('设置分类')}>
            {tabs.map((item, index) => {
              const Icon = item.icon
              return <button key={item.id} ref={element => { tabRefs.current[index] = element }} type="button" role="tab" id={`${id}-${item.id}-tab`} aria-selected={tab === item.id} aria-controls={`${id}-${item.id}-panel`} tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)}
                onKeyDown={event => {
                  let next = index
                  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % tabs.length
                  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index + tabs.length - 1) % tabs.length
                  else if (event.key === 'Home') next = 0
                  else if (event.key === 'End') next = tabs.length - 1
                  else return
                  event.preventDefault()
                  setTab(tabs[next].id)
                  tabRefs.current[next]?.focus()
                }}><Icon size={15} aria-hidden="true" /><span>{t(item.label)}</span></button>
            })}
          </div>
          <div className="settings-content">
            <div className="settings-tabpanel settings-interface" id={`${id}-interface-panel`} role="tabpanel" aria-labelledby={`${id}-interface-tab`} hidden={tab !== 'interface'} tabIndex={0}>
              <div className="appearance-field appearance-field-wide">
                <span className="appearance-field-label" id="appearance-mode-label">{t('明暗模式')}</span>
                <div className="mode-cards" id="appearance-mode" role="group" aria-labelledby="appearance-mode-label">
                  {modes.map(item => <button key={item.value} type="button" className={`mode-card mode-preview-${item.value}`} value={item.value} aria-pressed={mode === item.value} onClick={() => changeMode(item.value)}>
                    <span className={`mode-swatch swatch-${item.value}`} aria-hidden="true">
                      <span className="swatch-bar" />
                      <span className="swatch-card" />
                      <span className="swatch-accent" />
                    </span>
                    <span className="mode-card-meta">
                      <strong>
                        {item.value === 'system' ? <Monitor size={13} aria-hidden="true" /> : item.value === 'light' ? <Sun size={13} aria-hidden="true" /> : <Moon size={13} aria-hidden="true" />}
                        {t(item.label)}
                      </strong>
                      <small>{t(item.desc)}</small>
                    </span>
                  </button>)}
                </div>
              </div>

              <div className="appearance-field">
                <span className="appearance-field-label" id="interface-language-label">{t('界面语言')}</span>
                <div className="appearance-options" id="interface-language" role="group" aria-labelledby="interface-language-label" aria-describedby="interface-language-help">
                  {languages.map(([value, label]) => <button key={value} type="button" className="button" value={value} aria-pressed={locale === value} onClick={() => setLocale(value)}>{label}</button>)}
                </div>
                <p className="appearance-hint" id="interface-language-help">{t('仅切换界面语言，评审内容与批注保留原文。')}</p>
              </div>

              <div className="appearance-field">
                <span className="appearance-field-label" id="code-layout-label">{t('代码对照布局')}</span>
                <div className="appearance-options" id="code-layout" role="group" aria-labelledby="code-layout-label">
                  <button type="button" className="button" value="split" aria-pressed={codeSplit} onClick={() => onCodeSplitChange(true)}>{t('并排')}</button>
                  <button type="button" className="button" value="unified" aria-pressed={!codeSplit} onClick={() => onCodeSplitChange(false)}>{t('统一')}</button>
                </div>
              </div>

              <div className="appearance-field appearance-field-wide">
                <span className="appearance-field-label">{t('画布与阅读偏好')}</span>
                <div className="settings-toggles">
                  <label className="settings-toggle-row">
                    <span>
                      <strong>{t('显示缩略图导览')}</strong>
                      <small>{t('在宽屏大图中快速定位整体流程位置')}</small>
                    </span>
                    <input type="checkbox" checked={showMinimap} onChange={event => onShowMinimapChange(event.target.checked)} />
                  </label>
                  <label className="settings-toggle-row">
                    <span>
                      <strong>{t('在节点卡片展示源码位置')}</strong>
                      <small>{t('有关联源码的步骤在卡片底部显示文件与行号，点击直达代码 diff')}</small>
                    </span>
                    <input type="checkbox" checked={showNodeCode} onChange={event => onShowNodeCodeChange(event.target.checked)} />
                  </label>
                </div>
              </div>
              {onSaveServerPrefs && onLoadServerPrefs && <div className="appearance-field appearance-field-wide">
                <span className="appearance-field-label">{t('跨端口偏好同步')}</span>
                <div className="tool-group">
                  <button type="button" className="button" onClick={() => void onSaveServerPrefs().then(msg => setSyncNotice(msg))}>{t('保存到本机服务')}</button>
                  <button type="button" className="button" onClick={() => void onLoadServerPrefs().then(msg => setSyncNotice(msg))}>{t('从本机服务载入')}</button>
                </div>
                {syncNotice && <p className="appearance-hint" role="status" aria-live="polite">{t(syncNotice)}</p>}
              </div>}
            </div>
            <div className="settings-tabpanel" id={`${id}-shortcuts-panel`} role="tabpanel" aria-labelledby={`${id}-shortcuts-tab`} hidden={tab !== 'shortcuts'} tabIndex={0}><ShortcutSettings /></div>
            <div className="settings-tabpanel" id={`${id}-version-panel`} role="tabpanel" aria-labelledby={`${id}-version-tab`} hidden={tab !== 'version'} tabIndex={0}><VersionSettings /></div>
          </div>
        </div>
      </div>}
    </dialog>, document.body)}
  </div>
}
