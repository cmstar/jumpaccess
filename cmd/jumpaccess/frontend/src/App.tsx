import { lazy, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Boxes,
  Bug,
  ChevronDown,
  Clock3,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  FileCode2,
  FolderOutput,
  FolderOpen,
  KeyRound,
  ImageIcon,
  Layers3,
  LogIn,
  LogOut,
  Minus,
  MoreHorizontal,
  Palette,
  PanelTopClose,
  Pencil,
  Plus,
  Plug,
  RefreshCcw,
  RotateCcw,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Square,
  SlidersHorizontal,
  Tags,
  TerminalSquare,
  Trash2,
  Unplug,
  X,
} from 'lucide-react'

import './App.css'
import { AssetIcon } from './components/AssetIcon'
import { NotificationProvider, useNotifications } from './components/Notifications'
import { useCopyText } from './components/useCopyText'
import { MCPWorkspace } from './components/MCPWorkspace'
import { PageHeading } from './components/PageHeading'
import { useTerminalFullscreen } from './model/useTerminalFullscreen'
import { useTabShortcuts } from './model/useTabShortcuts'
import { filterQuickAssets, useQuickSearch } from './model/useQuickSearch'
import { matchAsset, parseAssetSearch } from './model/assetSearch'
import { emptyTagCatalog, type SaveTagChange, type TagCatalog } from './lib/tags'
import { TagManagement } from './components/TagManagement'
import { AssetTags, TagSummary } from './components/TagAssets'
import { syncAssetPages } from './model/syncAssetPages'
import { useDailyAssetSync } from './model/useDailyAssetSync'
import { DeveloperSettings } from './components/DeveloperSettings'
import appIconURL from '../../build/appicon.svg'
import type { TerminalActions } from './components/TerminalPane'
import { SFTPPane } from './components/SFTPPane'
import { ZmodemToolbar } from './components/ZmodemToolbar'
import { SSHTransferProgress } from './components/SSHTransferProgress'
import { ZmodemController, decodeBytes } from './lib/zmodem'
import type { ZmodemState } from './lib/zmodemTypes'
import { TerminalSchemeSelect } from './components/TerminalSchemeSelect'
import { TerminalBackgroundProvider, TerminalBackgroundSurface } from './components/TerminalBackground'
import { TerminalBackgroundSettings } from './components/TerminalBackgroundSettings'
import { terminalScheme } from './model/terminalTheme'
import { TerminalOutput } from './model/terminalOutput'
import { TerminalScrollbackInput } from './components/TerminalScrollbackInput'
import { useHostKeyPrompts } from './model/useHostKeyPrompts'
import { type TabDisplayNames, useTabDisplayNames } from './model/useTabDisplayNames'
import {
  type Account,
  type Alias,
  type Asset,
  type AssetDetail,
  type AssetPage,
  type AuthStatus,
  type Backend,
  type BootstrapState,
  type HostKeyPrompt,
  type LoginAttempt,
  type Organization,
  type Preferences,
  type ProfileSummary,
  type SessionLatency,
  type SessionState,
  type SFTPState,
  type TerminalRightClickAction,
  type TerminalCursorStyle,
  type TerminalScrollbarVisibility,
  type ThemeMode,
  type Workspace,
  wailsBackend,
} from './lib/backend'
import {
  type AppTab,
  type ConnectionTab,
  emptyTabWorkspace,
  reduceTabs,
  type SSHDescriptor,
  type SSHTab,
  type SFTPTab,
  isConnectionTab,
  type SingletonTabKind,
  type TabAction,
  type TabWorkspace,
} from './model/tabs'

type AliasFilter = 'all' | 'with-alias' | 'without-alias'
const TerminalPreview = lazy(() => import('./components/TerminalPreview').then((module) => ({ default: module.TerminalPreview })))

interface PendingConnection {
  protocol: 'ssh' | 'sftp'
  asset: AssetDetail
  organization: string
  target: string
  alias: string
}

interface AppProps {
  backend?: Backend
}

const pageSize = 100
const disconnectedMessage = 'Connection closed.\r\n\r\nPress Enter to reconnect ...\r\n'
const TerminalPane = lazy(() => import('./components/TerminalPane').then((module) => ({ default: module.TerminalPane })))

function hydrateWorkspace(workspace: Workspace): TabWorkspace {
  return reduceTabs(emptyTabWorkspace, {
    type: 'hydrate',
    workspace: {
      activeTabID: workspace.activeTabId,
      tabs: (workspace.tabs ?? []).map((tab): AppTab => {
        if (tab.type === 'ssh' || tab.type === 'sftp') return {
          id: tab.id,
          kind: tab.type,
          connectionStatus: 'disconnected',
          descriptor: {
            profile: tab.profile ?? '',
            organization: tab.organization ?? '',
            target: tab.target ?? '',
            account: tab.account ?? '',
            assetID: tab.assetId ?? '',
            assetName: tab.assetName ?? '',
            alias: tab.alias ?? '',
          },
        }
        const kind = tab.type as SingletonTabKind
        return { id: `system:${kind}`, kind } as AppTab
      }),
    },
  })
}

function startupWorkspace(state: BootstrapState): TabWorkspace {
  const restored = hydrateWorkspace(state.workspace)
  const currentProfile = state.profiles.find((item) => item.name === state.currentProfile)
  return currentProfile?.auth.loggedIn
    ? restored
    : reduceTabs(restored, { type: 'open-singleton', kind: 'profiles' }, state.preferences.newTabPosition)
}

function persistableWorkspace(workspace: TabWorkspace): Workspace {
  return {
    activeTabId: workspace.activeTabID,
    tabs: workspace.tabs.map((tab) => isConnectionTab(tab) ? {
      id: tab.id,
      type: tab.kind,
      profile: tab.descriptor.profile,
      organization: tab.descriptor.organization,
      target: tab.descriptor.target,
      account: tab.descriptor.account,
      assetId: tab.descriptor.assetID,
      assetName: tab.descriptor.assetName,
      alias: tab.descriptor.alias,
    } : { id: tab.id, type: tab.kind }),
  }
}

function newSSHTabID(): string {
  return globalThis.crypto?.randomUUID?.() ?? `ssh-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function tabTitle(tab: AppTab): string {
  if (isConnectionTab(tab)) return tab.descriptor.alias || tab.descriptor.assetName || tab.descriptor.target
  return { assets: '资产', tags: '标签管理', profiles: 'Profile', settings: '设置', mcp: 'Agent MCP' }[tab.kind]
}

function tabTooltip(tab: SSHTab | SFTPTab, names: TabDisplayNames): string {
  const descriptor = tab.descriptor
  return [
    descriptor.alias ? `Alias: ${descriptor.alias}` : '',
    `Asset: ${descriptor.assetName || descriptor.target}`,
    descriptor.assetID ? `ID: ${descriptor.assetID}` : '',
    `Profile: ${descriptor.profile}`,
    `Organization: ${names.organization}`,
    descriptor.account ? `Account: ${names.account}` : '',
  ].filter(Boolean).join('\n')
}

function AppLogo({ labelled = false, className = '' }: { labelled?: boolean; className?: string }) {
  return <img alt={labelled ? 'JumpAccess 应用图标' : ''} className={`app-logo ${className}`.trim()} src={appIconURL} />
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.startsWith('login required')
    ? '当前 Profile 需要登录，请在 Profile 页面完成认证。'
    : message
}

function supportsProtocol(detail: AssetDetail | undefined, protocol: 'ssh' | 'sftp'): boolean {
  return detail?.protocols.some((item) => item.name.toLowerCase() === protocol) === true
}

function accountLabel(account: Account): string {
  return account.username || account.alias || account.name || account.id
}

function formatSyncTime(value: Date | null): string {
  if (!value) return '尚未同步'
  const now = new Date()
  const time = value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  if (value.getFullYear() === now.getFullYear() && value.getMonth() === now.getMonth() && value.getDate() === now.getDate()) {
    return time
  }
  const date = value.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
  return `${date} ${time}`
}

function authPresentation(auth?: AuthStatus): { description: string; offline: boolean; title: string } {
  if (!auth?.loggedIn) return { title: '需要登录', description: '打开 Profile 管理', offline: true }
  const remaining = auth.expiresAt ? new Date(auth.expiresAt).getTime() - Date.now() : Number.POSITIVE_INFINITY
  if (auth.expired || remaining <= 0) {
    return auth.refreshAvailable
      ? { title: '已认证', description: '可自动续期', offline: false }
      : { title: '认证已过期', description: '请重新登录', offline: true }
  }
  return { title: '已认证', description: auth.expiresAt ? `${Math.max(1, Math.round(remaining / 60_000))} 分钟后到期` : 'Token 有效', offline: false }
}

function useDismissiblePopover(open: boolean, onDismiss: () => void) {
  const root = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) dismiss.current()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss.current()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])
  return root
}

function ContextSelect({ ariaLabel, icon, label, onChange, options, value }: {
  ariaLabel: string
  icon?: ReactNode
  label: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  value: string
}) {
  const [open, setOpen] = useState(false)
  const root = useDismissiblePopover(open, () => setOpen(false))
  const selected = options.find((option) => option.value === value)
  const selectedLabel = selected?.label || value || '未选择'
  return <div className="context-select" ref={root}>{icon ? <span className="context-icon">{icon}</span> : null}<div className="context-select-control"><button aria-expanded={open} aria-haspopup="listbox" aria-label={`${ariaLabel}：${selectedLabel}`} className="context-trigger" onClick={() => setOpen((current) => !current)} type="button"><span><small>{label}</small><strong>{selectedLabel}</strong></span><ChevronDown /></button>{open ? <div aria-label={ariaLabel} className="context-options" role="listbox">{options.map((option) => <button aria-selected={option.value === value} className={option.value === value ? 'selected' : ''} key={option.value} onClick={() => { setOpen(false); if (option.value !== value) onChange(option.value) }} role="option" type="button"><span>{option.label}</span>{option.value === value ? <span className="selected-mark">✓</span> : null}</button>)}</div> : null}</div></div>
}

function AliasFilterMenu({ onChange, value }: { onChange: (value: AliasFilter) => void; value: AliasFilter }) {
  const [open, setOpen] = useState(false)
  const root = useDismissiblePopover(open, () => setOpen(false))
  return <div className="filter-menu" ref={root}><button aria-expanded={open} aria-haspopup="true" aria-label="筛选" className="button secondary" onClick={() => setOpen((current) => !current)} type="button"><SlidersHorizontal />筛选{value !== 'all' ? <em>1</em> : null}<ChevronDown /></button>{open ? <div className="popover filter-popover" role="group" aria-label="当前页 Alias 筛选"><strong>当前页 Alias 状态</strong>{([['all', '全部'], ['with-alias', '已有 Alias'], ['without-alias', '未创建 Alias']] as const).map(([filter, label]) => <label key={filter}><input autoComplete="off" type="radio" name="alias-filter" checked={value === filter} onChange={() => { onChange(filter); setOpen(false) }} />{label}</label>)}</div> : null}</div>
}

export default function App(props: AppProps) {
  return <NotificationProvider><AppContent {...props} /></NotificationProvider>
}

function AppContent({ backend = wailsBackend }: AppProps) {
  const { showInfo, showWarning, showError } = useNotifications()
  const copyText = useCopyText()
  const activeSync = useRef<AbortController | null>(null)
  const [syncBusy, setSyncBusy] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const [bootstrap, setBootstrap] = useState<BootstrapState | null>(null)
  const [workspace, setWorkspace] = useState<TabWorkspace>(emptyTabWorkspace)
  const [mcpRunning, setMCPRunning] = useState(false)
  const [terminalStyleRequest, setTerminalStyleRequest] = useState(0)
  const workspaceRef = useRef<TabWorkspace>(emptyTabWorkspace)
  const workspaceReady = useRef(false)
  const workspaceSaveQueue = useRef(Promise.resolve())
  const preferenceSaveQueue = useRef(Promise.resolve())
  const confirmedPreferences = useRef<Preferences | null>(null)
  const preferenceRevision = useRef(0)
  const connectionAttempts = useRef(new Map<string, symbol>())
  const pendingSFTPStates = useRef(new Map<string, SFTPState>())
  const pendingSessionStates = useRef(new Map<string, SessionState>())
  const [profile, setProfile] = useState('')
  const [organization, setOrganization] = useState('')
  const [organizations, setOrganizations] = useState<Organization[]>([])
  const [organizationsLoading, setOrganizationsLoading] = useState(false)
  const [assets, setAssets] = useState<AssetPage>({ count: 0, offset: 0, limit: pageSize, aliasCount: 0, results: [] })
  const [loadedAssets, setLoadedAssets] = useState<Asset[]>([])
  const [details, setDetails] = useState<Record<string, AssetDetail>>({})
  const cacheGeneration = useRef(0)
  const getAssetForDisplay = useCallback<Backend['getAsset']>(request => {
    const cached = request.profile === profile && request.organization === organization && details[request.asset]
    return cached ? Promise.resolve(cached) : backend.getAsset(request)
  }, [backend, details, organization, profile])
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({})
  const detailContext = useRef('')
  detailContext.current = `${profile}\0${organization}`
  const [selectedAssetID, setSelectedAssetID] = useState('')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [lastSynced, setLastSynced] = useState<Date | null>(null)
  const [aliasFilter, setAliasFilter] = useState<AliasFilter>('all')
  const [sshSFTPSupport, setSSHSFTPSupport] = useState<Record<string, boolean>>({})
  const [sessionDirectories, setSessionDirectories] = useState<Record<string, string>>({})
  const [sessionLatencies, setSessionLatencies] = useState<Record<string, SessionLatency>>({})
  const transferControllers = useRef(new Map<string, ZmodemController>())
  const [transferStates, setTransferStates] = useState<Record<string, ZmodemState>>({})
  const earlyOutput = useRef(new Map<string, TerminalOutput>())
  const terminalOutputs = useRef(new Map<string, TerminalOutput>())
  const disconnectedPrompts = useRef(new Set<string>())

  function outputFor(tabID: string) {
    let output = terminalOutputs.current.get(tabID)
    if (!output) {
      output = new TerminalOutput()
      terminalOutputs.current.set(tabID, output)
    }
    return output
  }

  function sshOutputFor(id: string) {
    const tab = workspaceRef.current.tabs.find((item): item is SSHTab => item.kind === 'ssh' && item.sessionID === id)
    if (tab) return outputFor(tab.id)
    let output = earlyOutput.current.get(id)
    if (!output) {
      output = new TerminalOutput()
      earlyOutput.current.set(id, output)
      if (earlyOutput.current.size > 64) {
        const oldest = earlyOutput.current.keys().next().value!
        earlyOutput.current.get(oldest)?.dispose()
        earlyOutput.current.delete(oldest)
      }
    }
    return output
  }

  function appendSSHOutput(id: string, data: string) {
    sshOutputFor(id).write(data)
  }

  function removeTerminalOutput(tabID: string) {
    terminalOutputs.current.get(tabID)?.dispose()
    terminalOutputs.current.delete(tabID)
    disconnectedPrompts.current.delete(tabID)
  }

  function transferFor(id: string) {
    if (!backend.zmodem) return undefined
    let controller = transferControllers.current.get(id)
    if (!controller) {
      controller = new ZmodemController(id, backend.zmodem, data => appendSSHOutput(id, data), state => setTransferStates(current => ({ ...current, [id]: state })), message => {
        const tab = workspaceRef.current.tabs.find((item): item is SSHTab => item.kind === 'ssh' && item.sessionID === id)
        if (tab) showInfo(`${tabTitle(tab)} ${message}`)
      })
      transferControllers.current.set(id, controller)
    }
    return controller
  }
  const [startupError, setStartupError] = useState('')
  const [aliasAsset, setAliasAsset] = useState<Asset | null>(null)
  const [aliasEditor, setAliasEditor] = useState<{ asset: Asset; alias: Alias } | null>(null)
  const [pendingAliasDeletion, setPendingAliasDeletion] = useState<Alias | null>(null)
  const [pendingConnection, setPendingConnection] = useState<PendingConnection | null>(null)
  const [quickOpen, setQuickOpen] = useState(false)
  const [quickQuery, setQuickQuery] = useState('')
  const [quickResults, setQuickResults] = useState<Asset[]>([])
  const [profileDialog, setProfileDialog] = useState(false)
  const [editingProfile, setEditingProfile] = useState<ProfileSummary | null>(null)
  const [loginAttempt, setLoginAttempt] = useState<LoginAttempt | null>(null)
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [licenseText, setLicenseText] = useState('')
  const hostKeyPrompts = useHostKeyPrompts(backend.resolveSSHHostKey)
  const hostKeyPrompt = hostKeyPrompts.prompt
  const [pendingQuit, setPendingQuit] = useState(false)
  const [pendingSFTPClose, setPendingSFTPClose] = useState<{ tab: SFTPTab; disconnectOnly: boolean } | null>(null)
  const [pendingDisconnect, setPendingDisconnect] = useState<SSHTab | null>(null)
  const [pendingProfileLogout, setPendingProfileLogout] = useState<ProfileSummary | null>(null)
  const [pendingProfileDeletion, setPendingProfileDeletion] = useState<ProfileSummary | null>(null)
  const [refreshingProfiles, setRefreshingProfiles] = useState<Set<string>>(() => new Set())
  const [terminalFontFamilies, setTerminalFontFamilies] = useState<string[]>([])
  const [terminalFontFamiliesLoaded, setTerminalFontFamiliesLoaded] = useState(false)

  const preferences = bootstrap?.preferences
  const currentProfile = bootstrap?.profiles.find((item) => item.name === profile)
  const currentProfileLoggedIn = currentProfile?.auth.loggedIn === true
  const syncingResources = refreshing || organizationsLoading || syncBusy
  const visitedPages = useMemo(() => new Map<string, Set<number>>(), [backend, profile, organization, currentProfile?.url, currentProfileLoggedIn])
  const markAssetSyncComplete = useDailyAssetSync(
    currentProfileLoggedIn && organization ? visitedPages : null, () => syncResources('automatic'),
  )
  const syncedNavigation = useRef<{ history: typeof visitedPages; search: string; offset: number } | null>(null)
  const currentAuth = authPresentation(currentProfile?.auth)
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabID)
  const terminalFullscreen = useTerminalFullscreen(backend, activeTab, showError, () => showInfo(navigator.platform.toLowerCase().includes('mac') ? '已进入全屏，按 F11 退出；鼠标移到顶部可显示退出按钮。' : '已进入全屏，按 F11 或 Alt+Enter 退出；鼠标移到顶部可显示退出按钮。'))
  const keyboardTabFocus = useRef('')
  useTabShortcuts(direction => {
    if (workspaceRef.current.tabs.length < 2) return
    void terminalFullscreen.runWindowed(() => {
      if (workspaceRef.current.tabs.length < 2 || document.querySelector('[role="dialog"]')) return
      dispatchTabs({ type: 'cycle', direction })
      keyboardTabFocus.current = workspaceRef.current.activeTabID
    })
  })
  useEffect(() => {
    if (!keyboardTabFocus.current) return
    if (keyboardTabFocus.current !== workspace.activeTabID) { keyboardTabFocus.current = ''; return }
    const frame = requestAnimationFrame(() => {
      keyboardTabFocus.current = ''
      if (document.querySelector('[role="dialog"]')) return
      const selected = document.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
      selected?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      const terminal = document.querySelector<HTMLTextAreaElement>('.tab-terminal:not([hidden]) .terminal-host .xterm-helper-textarea')
      if (!terminal && selected) selected.dataset.shortcutFocus = 'true'
      const target = terminal ?? selected
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [workspace])
  const filteredAssets = useMemo(() => assets.results.filter((asset) => {
    if (aliasFilter === 'with-alias') return asset.aliases.length > 0
    if (aliasFilter === 'without-alias') return asset.aliases.length === 0
    return true
  }), [aliasFilter, assets.results])
  const selectedAsset = filteredAssets.find((asset) => asset.id === selectedAssetID) ?? filteredAssets[0]
  const selectedDetail = selectedAsset ? details[selectedAsset.id] : undefined
  const [catalog, setCatalog] = useState(emptyTagCatalog)
  const loadTags = useCallback(async () => {
    try {
      const next = await backend.listTags()
      setCatalog(current => next.revision > current.revision ? next : current)
    } catch (reason) {
      showError(errorMessage(reason))
    }
  }, [backend, showError])
  useEffect(() => {
    if (quickOpen || activeTab?.kind === 'assets' || activeTab?.kind === 'tags') void loadTags()
  }, [loadTags, activeTab?.kind, quickOpen])
  const changeTag: SaveTagChange = async change => {
    try {
      const next = await backend.changeTag(change)
      setCatalog(current => next.revision > current.revision ? next : current)
      return next
    } catch (reason) {
      // CLI 等其他入口可能刚修改了同一份标签，刷新后由用户确认再提交。
      await loadTags()
      throw reason
    }
  }
  const assetSearch = useMemo(() => parseAssetSearch(search), [search])
  const searchRevision = debouncedSearch ? catalog.revision : 0
  const quickSearch = useMemo(() => parseAssetSearch(quickQuery), [quickQuery])
  const displayedQuickResults = useMemo(
    () => filterQuickAssets(loadedAssets.length ? loadedAssets : quickResults, quickSearch.terms, catalog),
    [loadedAssets, quickResults, quickSearch, catalog],
  )

  function dispatchTabs(action: TabAction) {
    const next = reduceTabs(workspaceRef.current, action, bootstrap?.preferences.newTabPosition)
    workspaceRef.current = next
    setWorkspace(next)
  }

  function openSingleton(kind: SingletonTabKind) {
    dispatchTabs({ type: 'open-singleton', kind })
  }

  function appendDisconnectedPrompt(tabID: string) {
    if (disconnectedPrompts.current.has(tabID)) return
    disconnectedPrompts.current.add(tabID)
    const output = outputFor(tabID)
    output.writeStatus(`${output.hasOutput ? '\r\n' : ''}${disconnectedMessage}`)
  }

  function clearSessionDirectory(tabID: string) {
    setSessionDirectories((current) => {
      if (!(tabID in current)) return current
      const next = { ...current }
      delete next[tabID]
      return next
    })
  }

  function clearSessionLatency(sessionID: string) {
    if (!sessionID) return
    setSessionLatencies((current) => {
      if (!(sessionID in current)) return current
      const next = { ...current }
      delete next[sessionID]
      return next
    })
  }

  function applySessionState(event: SessionState, tabID: string) {
    if (event.status !== 'active' && event.status !== 'closed' && event.status !== 'failed') return
    dispatchTabs({ type: 'session-state', sessionID: event.id, status: event.status, error: event.error })
    if (event.status === 'closed' || event.status === 'failed') {
      clearSessionLatency(event.id)
      clearSessionDirectory(tabID)
      appendDisconnectedPrompt(tabID)
      void backend.closeSSHSession(event.id).catch(() => undefined)
    }
  }

  useEffect(() => {
    let cancelled = false
    backend.bootstrap()
      .then((state) => {
        if (cancelled) return
        const restored = startupWorkspace(state)
        setBootstrap(state)
        setProfile(state.currentProfile)
        setOrganization(state.currentOrganization)
        workspaceRef.current = restored
        setWorkspace(restored)
        for (const tab of restored.tabs) if (tab.kind === 'ssh') appendDisconnectedPrompt(tab.id)
        setSessionDirectories({})
        setSessionLatencies({})
        workspaceReady.current = true
      })
      .catch((reason) => !cancelled && setStartupError(errorMessage(reason)))
    const offState = backend.onSessionState((event) => {
      if (event.status === 'active') void transferFor(event.id)?.probe()
      if (event.status === 'closed' || event.status === 'failed') {
        transferControllers.current.get(event.id)?.dispose()
        transferControllers.current.delete(event.id)
        setTransferStates(current => { const next = { ...current }; delete next[event.id]; return next })
      }
      const tab = workspaceRef.current.tabs.find((item): item is SSHTab => item.kind === 'ssh' && item.sessionID === event.id)
      if (!tab) {
        pendingSessionStates.current.set(event.id, event)
        if (pendingSessionStates.current.size > 64) {
          const oldest = pendingSessionStates.current.keys().next().value
          if (oldest) pendingSessionStates.current.delete(oldest)
        }
        return
      }
      applySessionState(event, tab.id)
    })
    const offOutput = backend.onSessionOutput((event) => {
      const controller = transferFor(event.id)
      const output = sshOutputFor(event.id)
      const acknowledge = () => {
        // 等 xterm 消费完这批文本，才允许事件桥继续接收下一块。
        void output.drain().then(() => event.sequence ? backend.acknowledgeSSHOutput?.(event.id, event.sequence) : undefined).catch(() => {})
      }
      if (controller) void controller.consume(event.encoding === 'base64' ? decodeBytes(event.data) : new TextEncoder().encode(event.data)).finally(acknowledge)
      else { appendSSHOutput(event.id, event.encoding === 'base64' ? new TextDecoder().decode(decodeBytes(event.data)) : event.data); acknowledge() }
    })
    const offLatency = backend.onSessionLatency((event) => {
      setSessionLatencies((current) => ({ ...current, [event.id]: event }))
    })
    const offQuit = backend.onQuitRequested(() => setPendingQuit(true))
    const offSFTP = backend.onSFTPState((event) => {
      const tab = workspaceRef.current.tabs.find((item) => item.kind === 'sftp' && item.sessionID === event.id)
      if (tab) applySFTPState(event)
      else {
        pendingSFTPStates.current.set(event.id, event)
        if (pendingSFTPStates.current.size > 64) pendingSFTPStates.current.delete(pendingSFTPStates.current.keys().next().value!)
      }
    })
    const offHostKey = backend.onHostKeyPrompt(hostKeyPrompts.enqueue)
    return () => {
      cancelled = true
      offState()
      offSFTP()
      offQuit()
      offOutput()
      offLatency()
      offHostKey()
      connectionAttempts.current.clear()
      pendingSessionStates.current.clear()
      for (const controller of transferControllers.current.values()) controller.dispose()
      transferControllers.current.clear()
      for (const output of earlyOutput.current.values()) output.dispose()
      earlyOutput.current.clear()
      for (const output of terminalOutputs.current.values()) output.dispose()
      terminalOutputs.current.clear()
      disconnectedPrompts.current.clear()
    }
  }, [backend])

  useEffect(() => {
    workspaceRef.current = workspace
    if (!workspaceReady.current) return
    const snapshot = persistableWorkspace(workspace)
    workspaceSaveQueue.current = workspaceSaveQueue.current
      .catch(() => undefined)
      .then(() => backend.saveWorkspace(snapshot))
      .catch((reason) => showError(errorMessage(reason)))
  }, [backend, workspace])

  useEffect(() => {
    const query = assetSearch.openQuote ? search.trimStart() : search.trim()
    if (query === debouncedSearch) return
    const timer = window.setTimeout(() => {
      setDebouncedSearch(query)
      setOffset(0)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [search, debouncedSearch, assetSearch.openQuote])

  useEffect(() => {
    setOrganizations([])
    if (!profile || !currentProfileLoggedIn) {
      setOrganizationsLoading(false)
      return
    }
    let cancelled = false
    setOrganizationsLoading(true)
    backend.listOrganizations(profile)
      .then((values) => {
        if (cancelled) return
        setOrganizations(values)
      })
      .catch((reason) => {
        if (cancelled) return
        showError(errorMessage(reason))
      })
      .finally(() => {
        if (cancelled) return
        setOrganizationsLoading(false)
      })
    return () => { cancelled = true }
  }, [backend, currentProfileLoggedIn, profile, currentProfile?.url])

  useEffect(() => {
    setSyncBusy(false)
    return () => {
      activeSync.current?.abort()
      activeSync.current = null
    }
  }, [visitedPages, debouncedSearch, offset, searchRevision])

  useEffect(() => {
    const applied = syncedNavigation.current
    syncedNavigation.current = null
    if (applied?.history === visitedPages && applied.search === debouncedSearch && applied.offset === offset) return
    if (!profile || !organization || !currentProfileLoggedIn) {
      setAssets({ count: 0, offset: 0, limit: pageSize, aliasCount: 0, results: [] })
      setLoadedAssets([])
      setQuickResults([])
      setRefreshing(false)
      return
    }
    let cancelled = false
    setRefreshing(true)
    backend.listAssets({ profile, organization, search: debouncedSearch, offset, limit: pageSize })
      .then(async (page) => {
        if (cancelled) return
        // 搜索结果可能因移除标签而缩减，旧页码已经超出范围。
        if (offset > 0 && offset >= page.count) {
          setOffset(Math.max(0, Math.floor((page.count - 1) / pageSize)) * pageSize)
          return
        }
        const offsets = visitedPages.get(debouncedSearch) ?? new Set<number>()
        offsets.add(offset)
        visitedPages.set(debouncedSearch, offsets)
        setAssets(page)
        // 搜索和翻页只改变资产页视图，快速连接保留当前上下文已加载的资产。
        setLoadedAssets((current) => !debouncedSearch && offset === 0 && page.results.length >= page.count
          ? page.results
          : [...new Map([...current, ...page.results].map((asset) => [asset.id, asset])).values()])
        setLastSynced(new Date())
        setSelectedAssetID((current) => page.results.some((asset) => asset.id === current) ? current : (page.results[0]?.id ?? ''))
        await syncProfileAuth(profile)
      })
      .catch((reason) => {
        if (cancelled) return
        showError(errorMessage(reason))
      })
      .finally(() => {
        if (cancelled) return
        setRefreshing(false)
      })
    return () => { cancelled = true }
  }, [backend, currentProfileLoggedIn, debouncedSearch, offset, organization, profile, refreshKey, visitedPages, searchRevision])

  useEffect(() => {
    if (!profile || !organization || !currentProfileLoggedIn) return
    const wanted = [...new Map([...assets.results, ...(quickOpen ? displayedQuickResults : [])].map((asset) => [asset.id, asset])).values()].filter((asset) => !details[asset.id])
    if (!wanted.length) return
    let cancelled = false
    const context = `${profile}\0${organization}`
    setDetailErrors((current) => {
      const next = { ...current }
      wanted.forEach((asset) => { delete next[`${context}\0${asset.id}`] })
      return next
    })
    void Promise.allSettled(wanted.map((asset) => backend.getAsset({ profile, organization, asset: asset.id })))
      .then((results) => {
        if (cancelled) return
        setDetails((current) => {
          const next = { ...current }
          results.forEach((result) => { if (result.status === 'fulfilled') next[result.value.id] ??= result.value })
          return next
        })
        setDetailErrors((current) => {
          const next = { ...current }
          results.forEach((result, index) => {
            if (result.status === 'rejected') next[`${context}\0${wanted[index].id}`] = errorMessage(result.reason)
          })
          return next
        })
      })
    return () => { cancelled = true }
  }, [backend, currentProfileLoggedIn, assets.results, organization, profile, quickOpen, displayedQuickResults, refreshKey])

  useEffect(() => {
    const theme = preferences?.theme ?? 'system'
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [preferences?.theme])

  useEffect(() => {
    if (activeTab?.kind !== 'settings' || terminalFontFamiliesLoaded) return
    let cancelled = false
    backend.listMonospaceFonts()
      .then((families) => {
        if (!cancelled) setTerminalFontFamilies(families)
      })
      .catch(() => {
        if (!cancelled) setTerminalFontFamilies([])
      })
      .finally(() => {
        if (!cancelled) setTerminalFontFamiliesLoaded(true)
      })
    return () => { cancelled = true }
  }, [activeTab?.kind, backend, terminalFontFamiliesLoaded])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) void terminalFullscreen.runWindowed(() => setQuickOpen(true))
      } else if (event.key === '/' && activeTab?.kind === 'assets' && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [activeTab?.kind, terminalFullscreen.runWindowed])

  useEffect(() => {
    const ensureWindowVisible = () => {
      void backend.ensureWindowVisible().catch(() => undefined)
      void loadTags()
    }
    window.addEventListener('focus', ensureWindowVisible)
    return () => window.removeEventListener('focus', ensureWindowVisible)
  }, [backend, loadTags])

  const reportQuickError = useCallback((reason: unknown) => showError(errorMessage(reason)), [showError])
  useQuickSearch({
    backend, profile, organization, site: currentProfile?.url, generation: cacheGeneration.current,
    enabled: quickOpen && !!profile && !!organization && currentProfileLoggedIn,
    query: quickQuery, terms: quickSearch.terms, catalog, loaded: loadedAssets, setLoaded: setLoadedAssets,
    setDetails, setResults: setQuickResults, onError: reportQuickError,
  })

  async function reloadBootstrap(preferredProfile?: string) {
    const state = await backend.bootstrap()
    const nextProfile = preferredProfile ?? state.currentProfile
    const nextOrganization = state.profiles.find((item) => item.name === nextProfile)?.organization ?? state.currentOrganization
    if (detailContext.current !== `${nextProfile}\0${nextOrganization}`) {
      setDetails({})
      setDetailErrors({})
      setAssets({ count: 0, offset: 0, limit: pageSize, aliasCount: 0, results: [] })
      setLoadedAssets([])
      setQuickResults([])
      setSelectedAssetID('')
      setOffset(0)
      setLastSynced(null)
      setPendingConnection(null)
      setAliasAsset(null)
      setAliasEditor(null)
      setPendingAliasDeletion(null)
    }
    setBootstrap(state)
    setProfile(nextProfile)
    setOrganization(nextOrganization)
  }

  async function run(action: () => Promise<void>) {
    try {
      await action()
    } catch (reason) {
      showError(errorMessage(reason))
    }
  }

  async function syncResources(trigger: 'manual' | 'automatic') {
    if (activeSync.current || syncingResources || !profile || !currentProfileLoggedIn) return
    if (!organization && organizations.length > 0) {
      showWarning('请先选择 Organization，再同步资产。')
      return
    }
    const controller = new AbortController()
    activeSync.current = controller
    setSyncBusy(true)
    try {
      const request = { profile, organization, search: debouncedSearch, offset, limit: pageSize }
      const cachedIDs = new Set([...loadedAssets.map(asset => asset.id), ...quickResults.map(asset => asset.id), ...Object.keys(details)])
      const [orgs, result] = await Promise.all([
        organizations.length ? organizations : backend.listOrganizations(profile),
        organization ? syncAssetPages(backend, request, visitedPages, cachedIDs, controller.signal) : null,
      ])
      if (controller.signal.aborted) return
      const auth = result ? await backend.getAuthStatus(profile) : null
      if (controller.signal.aborted) return
      setOrganizations(orgs)
      if (result && auth) {
        const { visible, assets: refreshed, removed, history } = result
        visitedPages.clear()
        for (const [search, offsets] of history) visitedPages.set(search, offsets)
        setAssets(visible)
        setLoadedAssets(current => {
          const merged = new Map(current.map(asset => [asset.id, asset]))
          for (const id of removed) merged.delete(id)
          for (const [id, asset] of refreshed) merged.set(id, asset)
          return Array.from(merged.values())
        })
        if (removed.size) {
          cacheGeneration.current++
          setDetails(current => Object.fromEntries(Object.entries(current).filter(([id]) => !removed.has(id))))
          setDetailErrors(current => {
            const next = { ...current }
            for (const id of removed) delete next[`${profile}\0${organization}\0${id}`]
            return next
          })
          setQuickResults(current => current.filter(asset => !removed.has(asset.id)))
        }
        setSelectedAssetID(current => visible.results.some(asset => asset.id === current) ? current : visible.results[0]?.id ?? '')
        if (visible.offset !== offset) {
          syncedNavigation.current = { history: visitedPages, search: debouncedSearch, offset: visible.offset }
          setOffset(visible.offset)
        }
        setBootstrap(current => current && { ...current, profiles: current.profiles.map(item => item.name === profile ? { ...item, auth } : item) })
        setLastSynced(new Date())
        markAssetSyncComplete()
      }
      if (trigger === 'automatic') return
      if (!orgs.length) showWarning(`${profile} 同步完成，但没有可用的 Organization。`)
      else if (!organization) showInfo(`${profile} Organization 同步成功，请选择 Organization 后查看资产。`)
      else showInfo(`${profile} 资产同步成功`)
    } catch (reason) {
      if (!controller.signal.aborted) showError(errorMessage(reason))
      controller.abort()
    } finally {
      if (activeSync.current === controller) {
        activeSync.current = null
        setSyncBusy(false)
      }
    }
  }

  async function addProfile(name: string, url: string) {
    await backend.addProfile(name, url)
    setProfileDialog(false)
    void run(async () => {
      await reloadBootstrap()
      setLoginAttempt(await backend.startLogin(name))
    })
  }

  async function updateProfileURL(item: ProfileSummary, url: string) {
    await backend.updateProfileURL(item.name, url)
    if (item.name === profile) {
      setAssets({ count: 0, offset: 0, limit: pageSize, aliasCount: 0, results: [] })
      setLoadedAssets([])
      setQuickResults([])
      setDetails({})
      setSelectedAssetID('')
      setLastSynced(null)
    }
    setEditingProfile(null)
    showWarning(`${item.name} 地址已更新，旧认证已清除，请重新登录。`)
    void run(() => reloadBootstrap())
  }

  async function syncProfileAuth(profileName: string) {
    const auth = await backend.getAuthStatus(profileName)
    setBootstrap((current) => current ? {
      ...current,
      profiles: current.profiles.map((item) => item.name === profileName ? { ...item, auth } : item),
    } : current)
  }

  async function ensureDetail(asset: Asset): Promise<AssetDetail> {
    return details[asset.id] ?? refreshDetail(asset)
  }

  async function refreshDetail(asset: Asset, requestedOrganization = organization): Promise<AssetDetail> {
    const context = `${profile}\0${organization}`
    const key = `${context}\0${asset.id}`
    const generation = cacheGeneration.current
    setDetailErrors((current) => { const next = { ...current }; delete next[key]; return next })
    try {
      const detail = await backend.getAsset({ profile, organization: requestedOrganization, asset: asset.id })
      if (detailContext.current !== context || cacheGeneration.current !== generation) throw new Error('资产范围已变化，请重新选择资产。')
      setDetails((current) => ({ ...current, [detail.id]: detail }))
      return detail
    } catch (reason) {
      setDetailErrors((current) => ({ ...current, [key]: errorMessage(reason) }))
      throw reason
    }
  }

  async function connectAsset(asset: Asset, protocol: 'ssh' | 'sftp' = 'ssh', alias?: Alias) {
    await run(async () => {
      const connectionOrg = protocol === 'sftp' && alias?.organization ? alias.organization : organization
      const detail = await refreshDetail(asset, connectionOrg)
      if (!supportsProtocol(detail, protocol)) throw new Error(`该资产未授权 ${protocol.toUpperCase()} 协议。`)
      const connection = { asset: detail, organization: connectionOrg, target: alias?.name ?? asset.id, alias: alias?.name ?? '', protocol }
      if (alias?.account) {
        await startConnection(connection, alias.account)
        return
      }
      if (detail.accounts.length === 0) throw new Error(`该资产没有可用于 ${protocol.toUpperCase()} 的账号。`)
      if (detail.accounts.length === 1) {
        await startConnection(connection, detail.accounts[0].id || detail.accounts[0].username)
        return
      }
      setPendingConnection(connection)
    })
  }

  function connectAlias(asset: Asset, alias: Alias, protocol: 'ssh' | 'sftp' = 'ssh') {
    return connectAsset(asset, protocol, alias)
  }

  async function startConnection({ asset, target, alias, protocol, organization }: PendingConnection, account: string) {
    const descriptor: SSHDescriptor = {
      profile,
      organization,
      target,
      alias,
      assetID: asset.id,
      assetName: asset.name,
      account,
    }
    if (protocol === 'sftp' && focusPendingSFTP(descriptor)) return
    const tabID = newSSHTabID()
    dispatchTabs({ type: protocol === 'ssh' ? 'open-ssh' : 'open-sftp', id: tabID, descriptor })
    if (protocol === 'ssh') {
      setSSHSFTPSupport((current) => ({ ...current, [tabID]: supportsProtocol(asset, 'sftp') }))
      await beginSSHConnection(tabID, descriptor, false)
    } else await beginSFTPConnection(tabID, descriptor)
    void syncProfileAuth(profile).catch((reason) => showError(errorMessage(reason)))
    setPendingConnection(null)
    setQuickOpen(false)
  }

  function focusPendingSFTP(descriptor: SSHDescriptor): boolean {
    const pending = workspaceRef.current.tabs.find((tab) => tab.kind === 'sftp' && ['connecting', 'reconnecting'].includes(tab.connectionStatus) && tab.descriptor.profile === descriptor.profile && tab.descriptor.organization === descriptor.organization && (tab.descriptor.assetID || tab.descriptor.target) === (descriptor.assetID || descriptor.target) && tab.descriptor.account === descriptor.account)
    if (!pending) return false
    dispatchTabs({ type: 'activate', id: pending.id })
    return true
  }

  async function connectSFTPFromSSH(tab: SSHTab) {
    if (!tab.sessionID || tab.connectionStatus !== 'active') return
    const directory = sessionDirectories[tab.id] || ''
    const descriptor = { ...tab.descriptor, target: tab.descriptor.assetID || tab.descriptor.target }
    if (focusPendingSFTP(descriptor)) return
    const tabID = newSSHTabID()
    dispatchTabs({ type: 'open-sftp', id: tabID, descriptor })
    await beginSFTPConnection(tabID, descriptor, directory, tab.sessionID)
  }

  async function beginSFTPConnection(tabID: string, descriptor: SSHDescriptor, directory = '', sourceSSHSessionId?: string) {
    if (connectionAttempts.current.has(tabID)) return
    const attempt = Symbol(tabID)
    connectionAttempts.current.set(tabID, attempt)
    dispatchTabs({ type: 'begin-connection', tabID, reconnecting: false })
    try {
      const session = await backend.startSFTPSession({ profile: descriptor.profile, organization: descriptor.organization, target: descriptor.target, account: descriptor.account, directory, ...(sourceSSHSessionId ? { sourceSSHSessionId } : {}) })
      if (connectionAttempts.current.get(tabID) !== attempt || !workspaceRef.current.tabs.some((tab) => tab.id === tabID && tab.kind === 'sftp')) {
        pendingSFTPStates.current.delete(session.id)
        await backend.closeSFTPSession(session.id)
        return
      }
      dispatchTabs({ type: 'attach-session', tabID, sessionID: session.id })
      const latest = pendingSFTPStates.current.get(session.id) ?? session
      pendingSFTPStates.current.delete(session.id)
      applySFTPState(latest)
    } catch (reason) {
      if (connectionAttempts.current.get(tabID) === attempt) dispatchTabs({ type: 'connection-error', tabID, error: errorMessage(reason) })
    } finally {
      if (connectionAttempts.current.get(tabID) === attempt) connectionAttempts.current.delete(tabID)
    }
  }

  function applySFTPState(event: SFTPState) {
    dispatchTabs({ type: 'connection-resolved', sessionID: event.id, descriptor: { ...(event.profile ? { profile: event.profile } : {}), ...(event.organization ? { organization: event.organization } : {}), ...(event.assetId ? { assetID: event.assetId, target: event.assetId } : {}), ...(event.assetName ? { assetName: event.assetName } : {}), ...(event.account ? { account: event.account } : {}) } })
    if (event.status === 'connecting') return
    dispatchTabs({ type: 'session-state', sessionID: event.id, status: event.status, error: event.error })
    if (event.status === 'active') dispatchTabs({ type: 'sftp-directory', sessionID: event.id, directory: event.directory, permissions: event.permissions })
  }

  async function reconnectTab(tab: SSHTab) {
    const current = workspaceRef.current.tabs.find((item): item is SSHTab => item.id === tab.id && item.kind === 'ssh')
    if (!current || connectionAttempts.current.has(tab.id) || current.connectionStatus === 'active' || current.connectionStatus === 'connecting' || current.connectionStatus === 'reconnecting') return
    await run(async () => {
      await beginSSHConnection(current.id, current.descriptor, true)
    })
  }

  async function restartSSHConnection(tab: SSHTab) {
    const current = workspaceRef.current.tabs.find((item): item is SSHTab => item.id === tab.id && item.kind === 'ssh')
    const sessionID = current?.sessionID
    if (!current || current.connectionStatus !== 'active' || !sessionID || connectionAttempts.current.has(tab.id)) return
    const attempt = Symbol(tab.id)
    connectionAttempts.current.set(tab.id, attempt)
    await run(async () => {
      try {
        await backend.closeSSHSession(sessionID)
        if (connectionAttempts.current.get(tab.id) !== attempt || !workspaceRef.current.tabs.some(item => item.id === tab.id)) return
        dispatchTabs({ type: 'session-state', sessionID, status: 'closed', error: '' })
        clearSessionLatency(sessionID)
        appendDisconnectedPrompt(tab.id)
        await beginSSHConnection(current.id, current.descriptor, true)
      } finally {
        if (connectionAttempts.current.get(tab.id) === attempt) connectionAttempts.current.delete(tab.id)
      }
    })
  }

  async function beginSSHConnection(tabID: string, descriptor: SSHDescriptor, reconnecting: boolean) {
    if (reconnecting) {
      void backend.getAsset({ profile: descriptor.profile, organization: descriptor.organization, asset: descriptor.assetID || descriptor.target })
        .then((detail) => setSSHSFTPSupport((current) => ({ ...current, [tabID]: supportsProtocol(detail, 'sftp') })))
        .catch(() => setSSHSFTPSupport((current) => ({ ...current, [tabID]: false })))
    }
    const attempt = Symbol(tabID)
    connectionAttempts.current.set(tabID, attempt)
    dispatchTabs({ type: 'begin-connection', tabID, reconnecting })
    clearSessionDirectory(tabID)
    disconnectedPrompts.current.delete(tabID)
    let output = outputFor(tabID)
    if (reconnecting && !output.hasSSHOutput) {
      // 恢复的 Tab 或从未收到输出的连接只有本地提示，可以从空屏开始。
      removeTerminalOutput(tabID)
      output = outputFor(tabID)
    }
    if (reconnecting) output.writeStatus(`${output.hasOutput ? '\r\n' : ''}Reconnecting ...\r\n`)
    try {
      if (reconnecting) {
        // 旧输出中的终端查询不能在新会话绑定后产生应答。
        await output.drain()
        if (connectionAttempts.current.get(tabID) !== attempt || !workspaceRef.current.tabs.some(item => item.id === tabID)) return
      }
      const session = await backend.startSSHSession({
        profile: descriptor.profile,
        organization: descriptor.organization,
        target: descriptor.target,
        account: descriptor.account,
        columns: 120,
        rows: 34,
      })
      const tabStillExists = workspaceRef.current.tabs.some((item) => item.id === tabID && item.kind === 'ssh')
      if (connectionAttempts.current.get(tabID) !== attempt || !tabStillExists) {
        pendingSessionStates.current.delete(session.id)
        earlyOutput.current.get(session.id)?.dispose()
        earlyOutput.current.delete(session.id)
        await backend.closeSSHSession(session.id)
        clearSessionLatency(session.id)
        return
      }
      const pendingOutput = earlyOutput.current.get(session.id)
      dispatchTabs({ type: 'attach-session', tabID, sessionID: session.id })
      if (pendingOutput) {
        earlyOutput.current.delete(session.id)
        // 接入原 Tab 队列，保持旧内容与输出确认；不能用早到数据替换终端。
        pendingOutput.forwardTo(output)
        void pendingOutput.drain().then(() => pendingOutput.dispose())
      }
      const pendingState = pendingSessionStates.current.get(session.id)
      if (session.status === 'active' && pendingState?.status !== 'active') void transferFor(session.id)?.probe()
      pendingSessionStates.current.delete(session.id)
      if (pendingState) {
        applySessionState(pendingState, tabID)
      } else {
        applySessionState(session, tabID)
      }
      connectionAttempts.current.delete(tabID)
    } catch (reason) {
      const isCurrent = connectionAttempts.current.get(tabID) === attempt
      connectionAttempts.current.delete(tabID)
      const tabStillExists = workspaceRef.current.tabs.some((item) => item.id === tabID && item.kind === 'ssh')
      if (!isCurrent || !tabStillExists) return
      dispatchTabs({ type: 'connection-error', tabID, error: errorMessage(reason) })
      appendDisconnectedPrompt(tabID)
      throw reason
    }
  }

  async function changeAliasAccount(alias: Alias, account: string) {
    await run(async () => {
      await backend.setAliasAccount({ profile, name: alias.name, account })
      updateAssetAliases((asset) => asset.aliases.map((item) => item.name === alias.name ? { ...item, account } : item))
    })
  }

  function updateAssetAliases(aliasesFor: (asset: Asset) => Alias[], countDelta = 0) {
    const update = <T extends Asset,>(asset: T): T => ({ ...asset, aliases: aliasesFor(asset) })
    setAssets((current) => ({ ...current, aliasCount: Math.max(0, current.aliasCount + countDelta), results: current.results.map(update) }))
    setLoadedAssets((current) => current.map(update))
    setQuickResults((current) => current.map(update))
    setDetails((current) => Object.fromEntries(Object.entries(current).map(([id, detail]) => [id, update(detail)])))
  }

  function adjustProfileAliasCount(delta: number) {
    setBootstrap((current) => current ? {
      ...current,
      profiles: current.profiles.map((item) => item.name === profile ? { ...item, aliasCount: Math.max(0, item.aliasCount + delta) } : item),
    } : current)
  }

  async function createAliasForAsset(asset: Asset, name: string, account: string) {
    await run(async () => {
      const created = await backend.createAlias({ profile, asset: asset.id, name, account })
      updateAssetAliases((item) => item.id === asset.id
        ? [...item.aliases, created].sort((left, right) => left.name.localeCompare(right.name))
        : item.aliases, 1)
      adjustProfileAliasCount(1)
      setAliasAsset(null)
    })
  }

  async function renameAliasForAsset(alias: Alias, newName: string) {
    await run(async () => {
      const renamed = await backend.renameAlias({ profile, currentName: alias.name, newName })
      const replaceAlias = (aliases: Alias[]) => aliases
        .map((item) => item.name === alias.name ? renamed : item)
        .sort((left, right) => left.name.localeCompare(right.name))
      updateAssetAliases((asset) => replaceAlias(asset.aliases))
      dispatchTabs({ type: 'rename-alias', profile, currentName: alias.name, newName: renamed.name })
      setAliasEditor(null)
    })
  }

  async function deleteAlias(alias: Alias) {
    await run(async () => {
      await backend.deleteAlias(profile, alias.name)
      updateAssetAliases((asset) => asset.aliases.filter((item) => item.name !== alias.name), -1)
      adjustProfileAliasCount(-1)
      setPendingAliasDeletion(null)
    })
  }

  async function requestSFTPClose(tab: SFTPTab, disconnectOnly = false) {
    await run(async () => {
      const tasks = tab.sessionID ? await backend.listSFTPTransfers(tab.sessionID) : []
      if (tasks.some((task) => ['queued', 'running', 'conflict'].includes(task.status))) {
        setPendingSFTPClose({ tab, disconnectOnly })
        return
      }
      if (disconnectOnly && tab.sessionID) await backend.closeSFTPSession(tab.sessionID)
      else await closeTab(tab)
    })
  }

  async function confirmSFTPClose() {
    if (!pendingSFTPClose) return
    const { tab, disconnectOnly } = pendingSFTPClose
    await run(async () => {
      if (disconnectOnly && tab.sessionID) await backend.closeSFTPSession(tab.sessionID)
      else await closeTab(tab)
      setPendingSFTPClose(null)
    })
  }

  function requestCloseTab(tab: AppTab) {
    if (tab.kind === 'sftp') { void requestSFTPClose(tab); return }
    if (tab.kind === 'ssh' && preferences?.confirmCloseActiveSession && (tab.connectionStatus === 'active' || tab.connectionStatus === 'connecting' || tab.connectionStatus === 'reconnecting')) {
      setPendingDisconnect(tab)
      return
    }
    void closeTab(tab)
  }

  async function disconnectTab(tab: SSHTab) {
    const current = workspaceRef.current.tabs.find((item): item is SSHTab => item.id === tab.id && item.kind === 'ssh')
    const sessionID = current?.sessionID
    if (!current || current.connectionStatus !== 'active' || !sessionID) return
    await run(async () => {
      await backend.closeSSHSession(sessionID)
    })
  }

  async function closeTab(tab: AppTab) {
    await run(async () => {
      connectionAttempts.current.delete(tab.id)
      const currentTab = workspaceRef.current.tabs.find((item) => item.id === tab.id)
      if (!currentTab) {
        setPendingDisconnect(null)
        return
      }
      if (currentTab.kind === 'ssh' && currentTab.sessionID) await backend.closeSSHSession(currentTab.sessionID)
      if (currentTab.kind === 'sftp' && currentTab.sessionID) await backend.closeSFTPSession(currentTab.sessionID)
      if (currentTab.kind === 'ssh' && currentTab.sessionID) clearSessionLatency(currentTab.sessionID)
      dispatchTabs({ type: 'close', id: currentTab.id })
      if (currentTab.kind === 'ssh') removeTerminalOutput(currentTab.id)
      if (currentTab.kind === 'ssh') clearSessionDirectory(currentTab.id)
      setPendingDisconnect(null)
    })
  }

  async function deleteProfile(item: ProfileSummary) {
    await run(async () => {
      await backend.deleteProfile(item.name)
      const removedTabs = workspaceRef.current.tabs.filter((tab): tab is ConnectionTab => isConnectionTab(tab) && tab.descriptor.profile === item.name)
      removedTabs.forEach((tab) => connectionAttempts.current.delete(tab.id))
      const removedTabIDs = new Set(removedTabs.map((tab) => tab.id))
      dispatchTabs({ type: 'drop-profile', profile: item.name })
      for (const id of removedTabIDs) removeTerminalOutput(id)
      setSessionDirectories((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !removedTabIDs.has(id))))
      const removedSessionIDs = new Set(removedTabs.flatMap((tab) => tab.sessionID ? [tab.sessionID] : []))
      setSessionLatencies((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !removedSessionIDs.has(id))))
      setPendingProfileDeletion(null)
      setDetails({})
      setSelectedAssetID('')
      await reloadBootstrap()
    })
  }

  async function refreshProfileAuth(name: string) {
    if (refreshingProfiles.has(name)) return
    setRefreshingProfiles((current) => new Set(current).add(name))
    try {
      await run(async () => {
        await backend.refreshAuth(name)
        await reloadBootstrap()
        showInfo(`${name} 认证刷新成功`)
      })
    } finally {
      setRefreshingProfiles((current) => {
        const next = new Set(current)
        next.delete(name)
        return next
      })
    }
  }

  async function logoutProfile(item: ProfileSummary) {
    await backend.logout(item.name)
    if (item.name === profile) {
      setAssets({ count: 0, offset: 0, limit: pageSize, aliasCount: 0, results: [] })
      setLoadedAssets([])
      setQuickResults([])
      setDetails({})
      setSelectedAssetID('')
      setLastSynced(null)
    }
    await reloadBootstrap()
    setPendingProfileLogout(null)
    showInfo(`${item.name} 已退出登录`)
  }

  async function savePreferences(next: Preferences) {
    if (!bootstrap) return
    confirmedPreferences.current ??= bootstrap.preferences
    const revision = ++preferenceRevision.current
    setBootstrap((current) => current ? { ...current, preferences: next } : current)
    // 连续选择立即预览，但按顺序写入；旧请求失败不能撤销用户的新选择。
    const save = preferenceSaveQueue.current.then(async () => {
      try {
        await backend.savePreferences(next)
        confirmedPreferences.current = next
      } catch (reason) {
        if (preferenceRevision.current === revision) {
          setBootstrap((current) => current ? { ...current, preferences: confirmedPreferences.current! } : current)
        }
        showError(errorMessage(reason))
      }
    })
    preferenceSaveQueue.current = save
    await save
  }

  async function quitApplication() {
    await workspaceSaveQueue.current.catch(() => undefined)
    await preferenceSaveQueue.current
    window.runtime?.Quit?.()
  }

  if (!bootstrap) {
    return <main className="loading-shell"><div className="brand-mark"><AppLogo /></div><h1>JumpAccess</h1><p>{startupError || '正在连接桌面服务…'}</p></main>
  }

  return (
    <TerminalBackgroundProvider backend={backend} settings={bootstrap.preferences.terminalBackground}><main className={`app-shell ${navigator.platform.toLowerCase().includes('mac') ? 'mac' : 'windows'}${terminalFullscreen.fullscreen ? ' terminal-fullscreen' : ''}`}>
      <TitleBar
        getAssetForDisplay={getAssetForDisplay}
        fullscreen={terminalFullscreen.fullscreen}
        backend={backend}
        mcpRunning={mcpRunning}
        activeTabID={workspace.activeTabID}
        auth={currentAuth}
        onActivate={(id) => dispatchTabs({ type: 'activate', id })}
        onClose={requestCloseTab}
        onMinimize={() => void backend.minimizeWindow()}
        onOpenQuick={() => setQuickOpen(true)}
        onOpenSingleton={openSingleton}
        onMove={(id, toIndex) => dispatchTabs({ type: 'move', id, toIndex })}
        onQuit={() => void quitApplication()}
        profile={profile}
        showTabCloseButtons={bootstrap.preferences.showTabCloseButtons}
        tabs={workspace.tabs}
      />
      {terminalFullscreen.fullscreen && activeTab?.kind === 'ssh' ? <div className="fullscreen-exit-area">
        <div className="fullscreen-exit-controls"><span>{tabTitle(activeTab)} · {activeTab.descriptor.account}</span><button className="button secondary small" type="button" onClick={() => void terminalFullscreen.exit()} title="退出全屏 (F11)"><X />退出全屏</button></div>
      </div> : null}
      <section className="workspace">
        {activeTab?.kind === 'assets' ? <header className="asset-context-bar">
          <div className="context-switchers">
            <ContextSelect ariaLabel="当前 Profile" icon={<Server />} label="Profile" onChange={(value) => void run(async () => { await backend.useProfile(value); await reloadBootstrap(value); setOffset(0); setDetails({}) })} options={bootstrap.profiles.map((item) => ({ value: item.name, label: item.name }))} value={profile} />
            <div className="context-divider" />
            <ContextSelect ariaLabel="当前 Organization" label="Organization" onChange={(value) => void run(async () => { await backend.setOrganization(profile, value); await reloadBootstrap(profile) })} options={organizations.map((item) => ({ value: item.id, label: item.name }))} value={organization} />
          </div>
        </header> : null}


        {!activeTab ? <StartPage onAction={(action) => action === 'quick' ? setQuickOpen(true) : openSingleton(action)} /> : null}

        {workspace.tabs.some((tab) => tab.kind === 'assets') ? (
          <div className="content" hidden={activeTab?.kind !== 'assets'}>
            <section className="asset-pane">
              <PageHeading eyebrow="资源发现" title="资产" description="浏览当前 Organization 中有权访问的资产，并建立已授权的 SSH 或 SFTP 连接。"><div className="refresh-controls"><span className="last-refreshed"><Clock3 />最近同步 {formatSyncTime(lastSynced)}</span><button className="button secondary" disabled={syncingResources || !profile || !currentProfileLoggedIn} onClick={() => void syncResources('manual')} type="button"><RefreshCcw className={syncingResources ? 'spin' : ''} />{syncingResources ? '同步中…' : '立即同步'}</button></div></PageHeading>
              {!profile ? <EmptyState title="尚未创建 Profile" action="添加 Profile" onAction={() => { openSingleton('profiles'); setProfileDialog(true) }} /> : <>
                <div className="asset-toolbar"><label className="search-box"><Search /><input autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} ref={searchRef} role="searchbox" aria-label="搜索资产或 Alias" aria-description={searchDescription} title={searchDescription} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索名称、地址、Asset ID、Alias 或标签" /><kbd>/</kbd></label><AliasFilterMenu onChange={setAliasFilter} value={aliasFilter} /></div>
                {assetSearch.openQuote && <SearchQuoteHint />}
                <div className="asset-table-card"><table><thead><tr><th>资产 ({assets.count})</th><th>类型</th><th>Alias ({assets.aliasCount})</th><th aria-label="操作" /></tr></thead><tbody>{filteredAssets.map((asset) => <AssetRow asset={asset} tags={<TagSummary asset={asset} catalog={catalog} terms={assetSearch.terms} />} detail={details[asset.id]} key={asset.id} onBind={(alias, account) => void changeAliasAccount(alias, account)} onConnect={() => void connectAsset(asset)} onConnectAlias={(alias) => void connectAlias(asset, alias)} onConnectSFTP={() => void connectAsset(asset, 'sftp')} onConnectAliasSFTP={(alias) => void connectAlias(asset, alias, 'sftp')} onCreateAlias={() => { setSelectedAssetID(asset.id); setAliasAsset(asset) }} onDeleteAlias={setPendingAliasDeletion} onEditAlias={(alias) => setAliasEditor({ asset, alias })} onEnsureDetail={() => void run(async () => { await ensureDetail(asset) })} onSelect={() => setSelectedAssetID(asset.id)} selected={asset.id === selectedAsset?.id} />)}</tbody></table>{filteredAssets.length === 0 ? <div className="table-empty"><Search /><strong>没有符合条件的资产</strong><span>请调整搜索、筛选或 Organization。</span></div> : null}{assets.count > pageSize ? <div className="table-footer"><span>{offset + 1}–{Math.min(offset + assets.results.length, assets.count)} / {assets.count}</span><div><button className="button secondary small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - pageSize))}>上一页</button><button className="button secondary small" disabled={offset + assets.results.length >= assets.count} onClick={() => setOffset(offset + pageSize)}>下一页</button></div></div> : null}</div>
              </>}
            </section>
            {selectedAsset ? <AssetDetailPane asset={selectedAsset} tags={<AssetTags key={selectedAsset.id} asset={selectedAsset} profile={profile} organization={organization} catalog={catalog} onChange={changeTag} onManage={() => openSingleton('tags')} />} detail={selectedDetail} error={detailErrors[`${profile}\0${organization}\0${selectedAsset.id}`]} onRetry={() => void ensureDetail(selectedAsset).catch(() => undefined)} onConnect={() => void connectAsset(selectedAsset)} onConnectSFTP={() => void connectAsset(selectedAsset, 'sftp')} onCopy={(value) => void copyText(value)} onCreateAlias={() => setAliasAsset(selectedAsset)} onBind={(alias, account) => void changeAliasAccount(alias, account)} onConnectAlias={(alias) => void connectAlias(selectedAsset, alias)} onConnectAliasSFTP={(alias) => void connectAlias(selectedAsset, alias, 'sftp')} onEditAlias={(alias) => setAliasEditor({ asset: selectedAsset, alias })} onDeleteAlias={setPendingAliasDeletion} /> : <aside className="detail-pane empty-detail"><Server /><span>选择一项资产查看详情</span></aside>}
          </div>
        ) : null}

        {workspace.tabs.filter((tab): tab is SFTPTab => tab.kind === 'sftp').map((tab) => <div className="sftp-tab-content" hidden={tab.id !== workspace.activeTabID} key={tab.id}><SFTPPane active={tab.id === workspace.activeTabID} backend={backend} tab={tab} onReconnect={() => void beginSFTPConnection(tab.id, tab.descriptor)} onDisconnect={() => void requestSFTPClose(tab, true)} /></div>)}
        {workspace.tabs.filter((tab): tab is SSHTab => tab.kind === 'ssh').map(tab => <SSHView key={tab.id} active={tab.id === workspace.activeTabID} fullscreen={terminalFullscreen.fullscreen} backend={backend} transfer={tab.sessionID ? transferStates[tab.sessionID] : undefined} onTransferCommand={command => { if (tab.sessionID) void transferFor(tab.sessionID)?.command(command, data => backend.writeSSHSession(tab.sessionID!, data)) }} onCancelTransfer={() => { if (tab.sessionID) transferControllers.current.get(tab.sessionID)?.cancel() }} canConnectSFTP={sshSFTPSupport[tab.id] === true} onConnectSFTP={() => void terminalFullscreen.runWindowed(() => connectSFTPFromSSH(tab))} currentDirectory={sessionDirectories[tab.id] ?? ''} latency={tab.sessionID ? sessionLatencies[tab.sessionID] : undefined} onCurrentDirectoryChange={(directory) => setSessionDirectories((current) => current[tab.id] === directory ? current : { ...current, [tab.id]: directory })} onDisconnect={() => void disconnectTab(tab)} onRestart={() => void restartSSHConnection(tab)} onReconnect={() => void reconnectTab(tab)} output={outputFor(tab.id)} preferences={bootstrap.preferences} tab={tab} />)}

        {activeTab?.kind === 'profiles' ? <section className="full-pane"><PageHeading eyebrow="连接上下文" title="Profile" description="管理 JumpServer 站点和认证状态。"><button className="button primary" onClick={() => setProfileDialog(true)}><Plus />添加 Profile</button></PageHeading><div className="profile-grid">{bootstrap.profiles.map((item) => <article className={item.name === profile ? 'profile-card current' : 'profile-card'} key={item.name}><div className="profile-card-top"><div className="profile-icon"><Layers3 /></div>{item.name === profile ? <span className="badge">使用中</span> : <button className="button secondary small" onClick={() => void run(async () => { await backend.useProfile(item.name); await reloadBootstrap(item.name) })}>启用</button>}</div><h2>{item.name}</h2><dl><div><dt>认证</dt><dd className={item.auth.loggedIn ? 'auth-ok' : 'auth-warn'}>{item.auth.loggedIn ? <><span className="status-dot" />已认证</> : <><ShieldAlert />需要登录</>}</dd></div><div><dt>Server URL</dt><dd className="profile-server-url" title={item.url}><span>{item.url}</span><button aria-label={`复制 ${item.name} Server URL`} className="profile-url-copy" onClick={() => void copyText(item.url)} title="复制 Server URL" type="button"><Copy /></button></dd></div></dl><div className="profile-card-actions">{item.auth.loggedIn ? <><button className="button ghost small" disabled={refreshingProfiles.has(item.name)} onClick={() => void refreshProfileAuth(item.name)}><RefreshCcw className={refreshingProfiles.has(item.name) ? 'spin' : ''} />{refreshingProfiles.has(item.name) ? '刷新中…' : '刷新认证'}</button><button className="button ghost small danger" onClick={() => setPendingProfileLogout(item)}><LogOut />退出</button></> : <button className="button primary small" onClick={() => void run(async () => setLoginAttempt(await backend.startLogin(item.name)))}><LogIn />登录</button>}<button aria-label={`编辑 ${item.name} Profile`} className="button ghost small" onClick={() => setEditingProfile(item)}><Pencil />编辑</button><button aria-label={`删除 ${item.name} Profile`} className="button ghost small danger" onClick={() => setPendingProfileDeletion(item)}><Trash2 />删除</button></div></article>)}{bootstrap.profiles.length === 0 ? <EmptyState title="尚未创建 Profile" action="添加 Profile" onAction={() => setProfileDialog(true)} /> : null}</div></section> : null}

        {workspace.tabs.some(tab => tab.kind === 'tags') ? <TagManagement catalog={catalog} hidden={activeTab?.kind !== 'tags'} onChange={changeTag} /> : null}
        <MCPWorkspace backend={backend.mcp} hidden={activeTab?.kind !== 'mcp'} preferences={bootstrap.preferences} onSavePreferences={next => void savePreferences(next)} onStatusChange={value => setMCPRunning(value.state === 'running' || value.state === 'external')} onTerminalStyle={() => { openSingleton('settings'); setTerminalStyleRequest(n => n + 1) }} />
        {workspace.tabs.some((tab) => tab.kind === 'settings') ? <SettingsView terminalStyleRequest={terminalStyleRequest} hidden={activeTab?.kind !== 'settings'} backend={backend} fontFamilies={terminalFontFamilies} onLicense={() => void run(async () => { setLicenseText(await backend.licenseText()); setLicenseOpen(true) })} onOpenConfig={() => void run(backend.openConfig)} onSave={(next) => void savePreferences(next)} preferences={bootstrap.preferences} version={bootstrap.version} /> : null}
      </section>

      {aliasAsset ? <AliasDialog asset={aliasAsset} detail={details[aliasAsset.id]} onCancel={() => setAliasAsset(null)} onEnsure={() => ensureDetail(aliasAsset)} onSave={(name, account) => void createAliasForAsset(aliasAsset, name, account)} /> : null}
      {aliasEditor ? <EditAliasDialog alias={aliasEditor.alias} asset={aliasEditor.asset} onCancel={() => setAliasEditor(null)} onSave={(name) => void renameAliasForAsset(aliasEditor.alias, name)} /> : null}
      {pendingAliasDeletion ? <DeleteAliasDialog alias={pendingAliasDeletion} onCancel={() => setPendingAliasDeletion(null)} onConfirm={() => void deleteAlias(pendingAliasDeletion)} /> : null}
      {pendingConnection ? <AccountDialog asset={pendingConnection.asset} accounts={pendingConnection.asset.accounts} onCancel={() => setPendingConnection(null)} onChoose={(account) => void run(() => startConnection(pendingConnection, account.id || account.username))} /> : null}
      {quickOpen && !pendingConnection ? <QuickConnectDialog assets={displayedQuickResults} catalog={catalog} search={quickSearch} details={details} detailError={(asset) => detailErrors[`${profile}\0${organization}\0${asset.id}`]} onRetry={(asset) => run(async () => { await ensureDetail(asset) })} onCancel={() => { setQuickOpen(false); setQuickQuery('') }} onConnectAsset={connectAsset} onConnectAlias={connectAlias} query={quickQuery} setQuery={setQuickQuery} /> : null}
      {profileDialog ? <ProfileDialog onCancel={() => setProfileDialog(false)} onSave={addProfile} /> : null}
      {editingProfile ? <EditProfileDialog profile={editingProfile} onCancel={() => setEditingProfile(null)} onSave={(url) => updateProfileURL(editingProfile, url)} /> : null}
      {loginAttempt ? <LoginDialog attempt={loginAttempt} onCancel={() => void run(async () => { await backend.cancelLogin(loginAttempt.id); setLoginAttempt(null) })} onComplete={(callback) => void run(async () => { await backend.completeLogin(loginAttempt.id, callback); showInfo(`${loginAttempt.profile} 登录成功`); setLoginAttempt(null); await reloadBootstrap(); setDetails({}); setRefreshKey((value) => value + 1) })} /> : null}
      {licenseOpen ? <Modal title="开源许可证" description="JumpAccess 及随附第三方组件的许可证信息。" onClose={() => setLicenseOpen(false)}><pre className="license-text">{licenseText}</pre><div className="dialog-actions"><button className="button primary" onClick={() => setLicenseOpen(false)}>关闭</button></div></Modal> : null}
      {hostKeyPrompt ? <HostKeyDialog prompt={hostKeyPrompt} onDecision={(accepted) => void run(async () => { await hostKeyPrompts.decide(accepted) })} /> : null}
      {pendingQuit ? <Modal title="停止传输并退出？" description="仍有未完成的文件传输。退出会停止这些任务。" onClose={() => setPendingQuit(false)}><div className="dialog-actions"><button className="button secondary" onClick={() => setPendingQuit(false)}>取消</button><button className="button primary danger" onClick={() => void run(async () => { await workspaceSaveQueue.current; await preferenceSaveQueue.current; await backend.confirmQuit(); setPendingQuit(false) })}>停止并退出</button></div></Modal> : null}
      {pendingSFTPClose ? <Modal title={pendingSFTPClose.disconnectOnly ? "停止传输并断开？" : "停止传输并关闭？"} description="此连接仍有未完成的传输。继续会停止这些任务。" onClose={() => setPendingSFTPClose(null)}><div className="dialog-actions"><button className="button secondary" onClick={() => setPendingSFTPClose(null)}>取消</button><button className="button primary danger" onClick={() => void confirmSFTPClose()}>{pendingSFTPClose.disconnectOnly ? '停止并断开' : '停止并关闭'}</button></div></Modal> : null}
      {pendingDisconnect ? <DisconnectSessionDialog tab={pendingDisconnect} onCancel={() => setPendingDisconnect(null)} onConfirm={() => void closeTab(pendingDisconnect)} /> : null}
      {pendingProfileLogout ? <LogoutProfileDialog profile={pendingProfileLogout} onCancel={() => setPendingProfileLogout(null)} onConfirm={() => logoutProfile(pendingProfileLogout)} /> : null}
      {pendingProfileDeletion ? <DeleteProfileDialog profile={pendingProfileDeletion} onCancel={() => setPendingProfileDeletion(null)} onConfirm={() => void deleteProfile(pendingProfileDeletion)} /> : null}
    </main></TerminalBackgroundProvider>
  )
}

function tabIcon(tab: AppTab) {
  if (tab.kind === 'tags') return <Tags />
  if (tab.kind === 'assets') return <Boxes />
  if (tab.kind === 'profiles') return <Layers3 />
  if (tab.kind === 'settings') return <Settings />
  if (tab.kind === 'mcp') return <Plug />
  if (tab.kind === 'sftp') return <FolderOpen />
  return <TerminalSquare />
}

function TitleBar({ backend, activeTabID, auth, fullscreen, getAssetForDisplay, mcpRunning, onActivate, onClose, onMinimize, onMove, onOpenQuick, onOpenSingleton, onQuit, profile, showTabCloseButtons, tabs }: {
  getAssetForDisplay: Backend['getAsset']
  mcpRunning: boolean
  fullscreen: boolean
  backend: Backend
  activeTabID: string
  auth: ReturnType<typeof authPresentation>
  onActivate: (id: string) => void
  onClose: (tab: AppTab) => void
  onMinimize: () => void
  onMove: (id: string, toIndex: number) => void
  onOpenQuick: () => void
  onOpenSingleton: (kind: SingletonTabKind) => void
  onQuit: () => void
  profile: string
  showTabCloseButtons: boolean
  tabs: AppTab[]
}) {
  const tabDisplayNames = useTabDisplayNames(backend, tabs, getAssetForDisplay)
  const mac = navigator.platform.toLowerCase().includes('mac')
  const runtime = window.runtime
  const [maximized, setMaximized] = useState(false)
  const [draggedTabID, setDraggedTabID] = useState('')
  const [dropTargetID, setDropTargetID] = useState('')
  const applyWindowState = (value: boolean) => {
    setMaximized(value)
    const flags = window.wails?.flags
    if (mac || !flags) return
    // Wails 2.14 的边缘光标检测不判断最大化，需同步关闭并清理上次命中的边缘。
    flags.enableResize = !value && !fullscreen
    if (value || fullscreen) {
      if (flags.resizeEdge) document.documentElement.style.cursor = flags.defaultCursor ?? ''
      flags.resizeEdge = undefined
    }
  }
  const toggleMaximized = () => {
    runtime?.WindowToggleMaximise?.()
    applyWindowState(!maximized)
  }
  useEffect(() => {
    if (mac) return
    let disposed = false
    const syncWindowState = () => {
      const state = runtime?.WindowIsMaximised?.()
      if (state) void state.then(value => { if (!disposed) applyWindowState(value) }).catch(() => undefined)
      else applyWindowState(false)
    }
    syncWindowState()
    window.addEventListener('resize', syncWindowState)
    window.addEventListener('focus', syncWindowState)
    return () => {
      disposed = true
      window.removeEventListener('resize', syncWindowState)
      window.removeEventListener('focus', syncWindowState)
    }
  }, [mac, runtime, fullscreen])
  const activateFromKeyboard = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = index
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = tabs.length - 1
    else return
    event.preventDefault()
    onActivate(tabs[nextIndex].id)
    const tabButtons = event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    tabButtons?.[nextIndex]?.focus()
  }
  return <header className="titlebar" hidden={fullscreen}>
    <div className="titlebar-brand" title="JumpAccess"><AppLogo /></div>
    <div aria-label="工作区 Tab" className="tab-strip" role="tablist">
      {tabs.map((tab, index) => <div
        className={[
          'workspace-tab',
          tab.id === activeTabID ? 'active' : '',
          tab.id === draggedTabID ? 'dragging' : '',
          tab.id === dropTargetID ? 'drag-target' : '',
        ].filter(Boolean).join(' ')}
        draggable
        key={tab.id}
        onAuxClick={(event) => {
          if (event.button !== 1) return
          event.preventDefault()
          onClose(tab)
        }}
        onMouseDown={(event) => {
          if (event.button === 1) event.preventDefault()
        }}
        onDragStart={(event) => {
          setDraggedTabID(tab.id)
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', tab.id)
        }}
        onDragOver={(event) => {
          const sourceID = draggedTabID || event.dataTransfer.getData('text/plain')
          if (!sourceID || sourceID === tab.id) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          setDropTargetID(tab.id)
        }}
        onDrop={(event) => {
          event.preventDefault()
          const sourceID = draggedTabID || event.dataTransfer.getData('text/plain')
          if (sourceID && sourceID !== tab.id) onMove(sourceID, index)
          setDraggedTabID('')
          setDropTargetID('')
        }}
        onDragEnd={() => {
          setDraggedTabID('')
          setDropTargetID('')
        }}
      >
        <button
          aria-selected={tab.id === activeTabID}
          className="tab-activate"
          onClick={() => onActivate(tab.id)}
          onMouseEnter={() => { if (isConnectionTab(tab)) tabDisplayNames.load(tab) }}
          onFocus={() => { if (isConnectionTab(tab)) tabDisplayNames.load(tab) }}
          onBlur={(event) => { delete event.currentTarget.dataset.shortcutFocus }}
          onKeyDown={(event) => {
            if (!['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) delete event.currentTarget.dataset.shortcutFocus
            activateFromKeyboard(event, index)
          }}
          role="tab"
          tabIndex={tab.id === activeTabID ? 0 : -1}
          title={isConnectionTab(tab) ? tabTooltip(tab, tabDisplayNames.names(tab)) : tabTitle(tab)}
          type="button"
        >
          {tabIcon(tab)}<span className="tab-labels">
            <span className="tab-primary">{tabTitle(tab)}</span>
            {tab.kind === 'ssh' && tab.descriptor.alias && tab.descriptor.assetName ? <small>{tab.descriptor.assetName}</small> : null}
          </span>
        </button>
        {showTabCloseButtons ? <button aria-label={`关闭 ${tabTitle(tab)} Tab`} className="tab-close" onClick={() => onClose(tab)} title="关闭 Tab" type="button"><X /></button> : null}
        {tab.id !== activeTabID && tabs[index + 1] && tabs[index + 1].id !== activeTabID
          ? <span aria-hidden="true" className="tab-separator" />
          : null}
      </div>)}
    </div>
    <button aria-label="新建连接" className="titlebar-button new-tab-button" onClick={onOpenQuick} title="新建连接 (Ctrl/Cmd+K)" type="button"><Plus /></button>
    <div className="titlebar-drag-region" onDoubleClick={toggleMaximized} />
    <nav aria-label="顶部快捷操作" className="titlebar-actions">
      <button aria-label="打开资产" className="titlebar-button" onClick={() => onOpenSingleton('assets')} title="资产" type="button"><Boxes /></button>
      <button aria-label="打开标签管理" className="titlebar-button" onClick={() => onOpenSingleton('tags')} title="标签管理" type="button"><Tags /></button>
      <button
        aria-label={`打开 Profile，认证状态：${profile || '未选择 Profile'}，${auth.title}`}
        className="titlebar-button profile-auth-button"
        onClick={() => onOpenSingleton('profiles')}
        title={`Profile · ${profile || '未选择 Profile'} · ${auth.title} · ${auth.description}`}
        type="button"
      ><span className="profile-status-icon"><Layers3 /><span aria-hidden="true" className={`auth-indicator ${auth.offline ? 'offline' : ''}`.trim()} /></span></button>
      <button aria-label="打开 MCP 模块" className="titlebar-button" onClick={() => onOpenSingleton('mcp')} title={`Agent MCP · ${mcpRunning ? '运行中' : '已停止'}`} type="button"><span className="titlebar-status-icon"><Plug /><span aria-hidden="true" className={`status-indicator ${mcpRunning ? '' : 'offline'}`.trim()} /></span></button>
      <button aria-label="打开设置" className="titlebar-button" onClick={() => onOpenSingleton('settings')} title="设置" type="button"><Settings /></button>
    </nav>
    {!mac ? <div aria-label="窗口控制" className="window-controls">
      <button aria-label="最小化" onClick={onMinimize} type="button"><Minus /></button>
      <button
        aria-label={maximized ? '还原窗口' : '最大化窗口'}
        onClick={toggleMaximized}
        title={maximized ? '还原窗口' : '最大化窗口'}
        type="button"
      >{maximized ? <Copy /> : <Square />}</button>
      <button aria-label="关闭窗口" className="window-close" onClick={onQuit} type="button"><X /></button>
    </div> : null}
  </header>
}

function StartPage({ onAction }: { onAction: (action: SingletonTabKind | 'quick') => void }) {
  return <section className="start-page">
    <AppLogo labelled className="start-page-logo" />
    <h1>开始使用 JumpAccess</h1>
    <p>打开工作区，或者直接建立一个 SSH 连接。</p>
    <div className="start-actions">
      <button className="start-action primary" onClick={() => onAction('quick')} type="button"><TerminalSquare /><span><strong>新建连接</strong><small>搜索 Asset 或 Alias</small></span></button>
      <button className="start-action" onClick={() => onAction('assets')} type="button"><Boxes /><span><strong>查看资产</strong><small>浏览当前 Organization</small></span></button>
      <button className="start-action" onClick={() => onAction('profiles')} type="button"><Layers3 /><span><strong>查看 Profile</strong><small>管理站点与认证</small></span></button>
      <button className="start-action" onClick={() => onAction('settings')} type="button"><Settings /><span><strong>打开设置</strong><small>调整终端与外观</small></span></button>
    </div>
  </section>
}

function SSHView({ active, fullscreen, backend, transfer, onTransferCommand, onCancelTransfer, canConnectSFTP, onConnectSFTP, currentDirectory, latency, onCurrentDirectoryChange, onDisconnect, onRestart, onReconnect, output, preferences, tab }: {
  active: boolean
  transfer?: ZmodemState
  onTransferCommand: (command: string) => void
  onCancelTransfer: () => void
  fullscreen: boolean
  backend: Backend
  currentDirectory: string
  canConnectSFTP: boolean
  onConnectSFTP: () => void
  latency?: SessionLatency
  onCurrentDirectoryChange: (directory: string) => void
  onDisconnect: () => void
  onRestart: () => void
  onReconnect: () => void
  output: TerminalOutput
  preferences: Preferences
  tab: SSHTab
}) {
  const copyText = useCopyText()
  const [terminalActions, setTerminalActions] = useState<TerminalActions | null>(null)
  const terminalTheme = terminalScheme(preferences.terminalColorScheme).theme
  const descriptor = tab.descriptor
  const status: SessionState['status'] = tab.connectionStatus === 'active'
    ? 'active'
    : tab.connectionStatus === 'failed' ? 'failed'
      : tab.connectionStatus === 'disconnected' ? 'closed' : 'connecting'
  const session: SessionState = {
    id: tab.sessionID ?? '',
    status,
    title: tabTitle(tab),
    profile: descriptor.profile,
    organization: descriptor.organization,
    asset: descriptor.assetName,
    target: descriptor.target,
    alias: descriptor.alias,
    assetId: descriptor.assetID,
    assetName: descriptor.assetName,
    account: descriptor.account,
    error: tab.error ?? '',
  }
  const assetName = descriptor.assetName || descriptor.target
  const statusLabel = status === 'active' ? '已连接'
    : status === 'connecting' ? '连接中'
      : status === 'failed' ? '连接失败' : '未连接'
  const latencyAvailable = status === 'active' && latency?.available
  const showLatency = status === 'active' || status === 'connecting'
  const latencyText = latencyAvailable ? `${latency.milliseconds} ms` : '— ms'
  const latencyClass = status === 'closed' || status === 'failed'
    ? 'offline'
    : !latencyAvailable
      ? 'latency-pending'
      : latency.milliseconds < 100
        ? 'latency-good'
        : latency.milliseconds <= 200 ? 'latency-warning' : 'latency-slow'
  const latencyTitle = latencyAvailable
    ? `${statusLabel} · 到 JumpServer SSH 网关的往返延迟 ${latency.milliseconds} ms`
    : status === 'active' ? `${statusLabel} · 正在检测 JumpServer SSH 网关延迟` : statusLabel
  const showStatusBar = preferences.terminalShowStatusBar && !fullscreen
  const hideToolbar = fullscreen && preferences.terminalFullscreenHideToolbar
  return <section hidden={!active} className={`terminal-panel tab-terminal${showStatusBar ? '' : ' terminal-statusbar-hidden'}${hideToolbar ? ' terminal-toolbar-hidden' : ''}`}>
    <div className="terminal-header" hidden={hideToolbar}>
      <div className="terminal-toolbar">
        <div className="terminal-toolbar-info">
          <strong className="terminal-toolbar-name">{descriptor.alias || assetName}</strong>
          {descriptor.alias && assetName ? <small className="terminal-toolbar-meta">{assetName}</small> : null}
          {descriptor.assetID ? <small className="terminal-toolbar-meta" title={descriptor.assetID}>{descriptor.assetID}</small> : null}
          <span className={`terminal-connection-metric${showLatency ? '' : ' latency-hidden'}`} title={latencyTitle}>
            <span aria-label={`连接状态：${statusLabel}`} className={`status-dot terminal-connection-status ${latencyClass}`} role="img" />
            {showLatency ? <small className="terminal-latency-value">{latencyText}</small> : null}
          </span>
        </div>
        <div className="terminal-toolbar-actions">
          <button aria-label="复制选中文本" className="icon-button" disabled={!terminalActions?.canCopy} onClick={() => void terminalActions?.copy()} title="复制选中文本 (Ctrl + Insert)" type="button"><ClipboardCopy /></button>
          <button aria-label="粘贴剪贴板文本" className="icon-button" disabled={status !== 'active' || !terminalActions || transfer?.busy} onClick={() => void terminalActions?.paste()} title="粘贴剪贴板文本 (Shift + Insert)" type="button"><ClipboardPaste /></button>
          <button aria-label="复制当前工作目录" className="icon-button" disabled={!currentDirectory} onClick={() => void copyText(currentDirectory)} title={`复制当前路径\n${currentDirectory || '当前路径不可用'}`} type="button"><FolderOutput /></button>
          <span aria-hidden="true" className="terminal-action-separator" />
          <button aria-label="从 SSH 连接 SFTP" className="icon-button" disabled={!canConnectSFTP || status !== 'active'} onClick={onConnectSFTP} title={canConnectSFTP && status === 'active' ? '连接SFTP' : '连接SFTP （当前不可用）'} type="button"><FolderOpen /></button>
          <ZmodemToolbar key={session.id} active={status === 'active'} state={transfer} onCommand={onTransferCommand} />
          <span aria-hidden="true" className="terminal-action-separator" />
          <button aria-label="重新连接" className="icon-button" disabled={status !== 'active' || !tab.sessionID} onClick={onRestart} title="重新连接" type="button"><RotateCcw /></button>
          <button aria-label={`断开 ${tabTitle(tab)} SSH 连接`} className="icon-button danger" disabled={status !== 'active' || !tab.sessionID} onClick={onDisconnect} title="断开连接" type="button"><Unplug /></button>
        </div>
      </div>
      <SSHTransferProgress key={session.id} state={transfer} onCancel={onCancelTransfer} />
    </div>
    <TerminalBackgroundSurface className="terminal-screen" style={{ backgroundColor: terminalTheme.background, color: terminalTheme.foreground }}><Suspense fallback={<div className="terminal-loading">正在加载终端…</div>}><TerminalPane active={active} backend={backend} transferBusy={transfer?.busy} onActionsChange={setTerminalActions} onCurrentDirectoryChange={onCurrentDirectoryChange} onReconnect={onReconnect} output={output} preferences={preferences} session={session} /></Suspense></TerminalBackgroundSurface>
    {showStatusBar ? <div className="terminal-statusbar"><span>SSH</span><span>xterm-256color</span><span>{tab.connectionStatus}</span>{transfer ? <span className="zmodem-status" role="status">{!transfer.checked ? '无法检测 rz/sz，可在终端手工运行' : !transfer.upload && !transfer.download ? '远程未找到 rz/sz' : 'ZMODEM 可用'}</span> : null}</div> : null}
  </section>
}

function EmptyState({ action, onAction, title }: { action: string; onAction: () => void; title: string }) {
  return <div className="empty-state"><Server /><h2>{title}</h2><button className="button primary" onClick={onAction}>{action}</button></div>
}

const searchDescription = '可匹配资产名称、地址、ID、别名、标签值或标记名。空格分隔的关键词须全部命中，双引号可包裹含空格的短语。'

function SearchQuoteHint() {
  return <p className="search-quote-hint" role="status">双引号尚未闭合，已按当前短语预览。输入两个双引号可表示一个双引号。</p>
}

function isAssetRowControl(target: EventTarget | null) {
  return target instanceof Element && target.closest('button, select, input, textarea, a, [role="menuitem"]') !== null
}

function AssetRow({ asset, detail, tags, onBind, onConnect, onConnectAlias, onConnectSFTP, onConnectAliasSFTP, onCreateAlias, onDeleteAlias, onEditAlias, onEnsureDetail, onSelect, selected }: {
  asset: Asset
  tags: ReactNode
  detail?: AssetDetail
  onBind: (alias: Alias, account: string) => void
  onConnect: () => void
  onConnectAlias: (alias: Alias) => void
  onConnectSFTP: () => void
  onConnectAliasSFTP: (alias: Alias) => void
  onCreateAlias: () => void
  onDeleteAlias: (alias: Alias) => void
  onEditAlias: (alias: Alias) => void
  onEnsureDetail: () => void
  onSelect: () => void
  selected: boolean
}) {
  const typeLabel = asset.type || asset.category || 'Asset'
  return <tr className={selected ? 'asset-row selected' : 'asset-row'} data-testid={`asset-row-${asset.id}`} onClick={(event) => { if (!isAssetRowControl(event.target)) onSelect() }}>
    <td className="asset-identity">
      <strong>{asset.name}</strong>
      <span className="asset-address">{asset.address}</span>
      {tags}
    </td>
    <td>
      <span className="type-label" title={typeLabel}>
        <AssetIcon asset={asset} decorative />
        <span>{typeLabel}</span>
      </span>
    </td>
    <td><div className="inline-alias-stack">{asset.aliases.map((alias) => <AssetAliasItem key={alias.name} alias={alias} detail={detail} onBind={onBind} onConnectAlias={onConnectAlias} onConnectAliasSFTP={onConnectAliasSFTP} onEditAlias={onEditAlias} onDeleteAlias={onDeleteAlias} onEnsureDetail={onEnsureDetail} />)}{asset.aliases.length === 0 ? <button className="inline-add-alias" aria-label="创建 Alias" onClick={onCreateAlias}><Plus />创建 Alias</button> : null}</div></td>
    <td><AssetRowActions asset={asset} detail={detail} onConnectSFTP={onConnectSFTP} onConnect={onConnect} onCreateAlias={onCreateAlias} /></td>
  </tr>
}

interface AliasActions {
  onBind: (alias: Alias, account: string) => void
  onConnectAlias: (alias: Alias) => void
  onConnectAliasSFTP: (alias: Alias) => void
  onEditAlias: (alias: Alias) => void
  onDeleteAlias: (alias: Alias) => void
}

function AssetAliasItem({ alias, detail, labelPrefix = '', onBind, onConnectAlias, onConnectAliasSFTP, onEditAlias, onDeleteAlias, onEnsureDetail }: AliasActions & {
  alias: Alias
  detail?: AssetDetail
  labelPrefix?: string
  onEnsureDetail?: () => void
}) {
  const knownAccounts = detail?.accounts ?? []
  const currentKnown = knownAccounts.some((account) => account.id === alias.account || account.username === alias.account)
  return <div className="inline-alias-item"><span className="inline-alias-name"><Tags />{alias.name}</span><div className="inline-alias-actions"><select autoComplete="off" aria-label={`${labelPrefix}${alias.name} 默认账号`} onFocus={onEnsureDetail} value={alias.account} onChange={(event) => onBind(alias, event.target.value)}><option value="">连接时询问</option>{alias.account && !currentKnown ? <option value={alias.account}>已绑定账号</option> : null}{knownAccounts.map((account) => <option key={account.id || account.username} value={account.id || account.username}>{accountLabel(account)}</option>)}</select>{supportsProtocol(detail, 'ssh') ? <button className="icon-button" aria-label={`${labelPrefix}使用 ${alias.name} 连接`} title="连接 SSH" onClick={() => onConnectAlias(alias)}><TerminalSquare /></button> : null}{supportsProtocol(detail, 'sftp') ? <button className="icon-button" aria-label={`${labelPrefix}使用 ${alias.name} 连接 SFTP`} title="连接 SFTP" onClick={() => onConnectAliasSFTP(alias)}><FolderOpen /></button> : null}<button className="icon-button" aria-label={`${labelPrefix}编辑 ${alias.name}`} title="编辑 Alias" onClick={() => onEditAlias(alias)}><Pencil /></button><button className="icon-button danger" aria-label={`${labelPrefix}删除 ${alias.name}`} title="删除 Alias" onClick={() => onDeleteAlias(alias)}><Trash2 /></button></div></div>
}

function AssetRowActions({ asset, detail, onConnect, onConnectSFTP, onCreateAlias }: { asset: Asset; detail?: AssetDetail; onConnect: () => void; onConnectSFTP: () => void; onCreateAlias: () => void }) {
  const copyText = useCopyText()
  const [open, setOpen] = useState(false)
  const root = useDismissiblePopover(open, () => setOpen(false))
  const act = (action: () => void) => {
    setOpen(false)
    action()
  }
  return <div className="row-actions" ref={root}>
    {supportsProtocol(detail, 'ssh') ? <button aria-label={`${asset.name}：连接 SSH`} className="icon-button" onClick={() => act(onConnect)} title="连接 SSH" type="button"><TerminalSquare /></button> : null}
    {supportsProtocol(detail, 'sftp') ? <button aria-label={`${asset.name}：连接 SFTP`} className="icon-button" onClick={() => act(onConnectSFTP)} title="连接 SFTP" type="button"><FolderOpen /></button> : null}
    <button aria-expanded={open} aria-haspopup="menu" aria-label={`${asset.name} 更多操作`} className="icon-button" onClick={() => setOpen((current) => !current)} title="更多操作" type="button"><MoreHorizontal /></button>
    {open ? <div className="popover right" role="menu"><button onClick={() => act(onCreateAlias)} role="menuitem"><Plus />创建 Alias</button><button onClick={() => act(() => void copyText(asset.address))} role="menuitem"><Copy />复制地址</button><button onClick={() => act(() => void copyText(asset.id))} role="menuitem"><Copy />复制 Asset ID</button></div> : null}
  </div>
}

function AssetDetailPane({ asset, detail, tags, error, onRetry, onConnect, onConnectSFTP, onCopy, onCreateAlias, ...aliasActions }: AliasActions & {
  asset: Asset
  tags: ReactNode
  detail?: AssetDetail
  error?: string
  onRetry: () => void
  onConnect: () => void
  onConnectSFTP: () => void
  onCopy: (value: string) => void
  onCreateAlias: () => void
}) {
  const unsupported = [...new Set(detail?.protocols.filter((protocol) => !['ssh', 'sftp'].includes(protocol.name.toLowerCase())).map((protocol) => protocol.name.toUpperCase()) ?? [])]
  const failed = !detail && !!error
  return <aside className="detail-pane" aria-label="资产详情">
    <div className="detail-overline">资产详情</div>
    <div className="detail-title"><div className="detail-icon"><AssetIcon asset={asset} /></div><div><h2>{asset.name}</h2><p>{[asset.category, asset.type].filter((value, index, values) => value && values.indexOf(value) === index).join(' / ')}</p></div></div>
    <dl className="asset-metadata">
      <div><dt>地址</dt><dd>{asset.address}<button aria-label="复制地址" onClick={() => onCopy(asset.address)}><Copy /></button></dd></div>
      <div><dt>授权协议</dt><dd className="asset-protocols">{detail ? detail.protocols.length ? detail.protocols.map((protocol) => <span className="badge outline" key={`${protocol.name}:${protocol.port}`}>{protocol.name.toUpperCase()} : {protocol.port}</span>) : '无' : failed ? '加载失败' : '加载中…'}</dd></div>
      <div><dt>Asset ID</dt><dd className="mono asset-id-value"><span className="asset-id-text" title={asset.id}>{asset.id}</span><button aria-label="复制 Asset ID" onClick={() => onCopy(asset.id)}><Copy /></button></dd></div>
    </dl>
    {tags}
    {failed ? <div className="asset-protocol-notice" role="alert"><strong>资产详情加载失败</strong><p>{error}</p><button className="button secondary small" aria-label="重新加载资产详情" onClick={onRetry}><RotateCcw />重试</button></div> : null}
    {unsupported.length ? <div className="asset-protocol-notice"><p>JumpAccess 暂不支持 {unsupported.join('、')} 协议。</p><small>当前支持 SSH 和 SFTP，可继续查看资产和管理 Alias。</small></div> : null}
    {detail && detail.protocols.length === 0 ? <div className="asset-protocol-notice"><p>当前没有可用的授权协议。</p><small>请联系管理员检查资产授权。</small></div> : null}
    <div className="detail-section-heading"><div><h3>可用账号</h3><span>{detail ? `${detail.accounts.length} 个` : failed ? '加载失败' : '加载中…'}</span></div><ShieldCheck /></div>
    <div className="account-list">{detail?.accounts.map((account) => <div className="account-card" key={account.id || account.username}><span className="account-icon"><KeyRound /></span><span><strong>{accountLabel(account)}</strong><small>{account.name && account.name !== account.username ? account.name : 'JumpServer 授权账号'}</small></span></div>)}{detail?.accounts.length === 0 ? <p className="detail-empty-alias">当前没有可用账号</p> : null}</div>
    <div className="connect-actions">{supportsProtocol(detail, 'ssh') ? <button className="button primary large" aria-label={`连接 ${asset.name}`} onClick={onConnect}><TerminalSquare />连接 SSH</button> : null}{supportsProtocol(detail, 'sftp') ? <button className="button primary large" aria-label={`使用 SFTP 连接 ${asset.name}`} onClick={onConnectSFTP}><FolderOpen />连接 SFTP</button> : null}</div>
    <section className="detail-alias-section" aria-label="资产 Alias">
      <div className="detail-section-heading"><div><h3>本地 Alias</h3><span>{asset.aliases.length} 个</span></div><button className="button ghost small" aria-label="添加 Alias" onClick={onCreateAlias}><Plus />添加</button></div>
      <div className="inline-alias-stack detail-alias-list">{asset.aliases.map((alias) => <AssetAliasItem key={alias.name} alias={alias} detail={detail} labelPrefix="详情：" onEnsureDetail={detail ? undefined : onRetry} {...aliasActions} />)}{asset.aliases.length === 0 ? <p className="detail-empty-alias">尚未配置 Alias</p> : null}</div>
    </section>
  </aside>
}

function TerminalFontInput({ families, onChange, value }: { families: string[]; onChange: (value: string) => void; value: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useDismissiblePopover(open, () => {
    setActiveIndex(-1)
    setEditing(false)
    setOpen(false)
    setQuery('')
  })
  const options = useMemo(() => {
    const unique = new Map<string, string>()
    for (const family of ['monospace', ...families, value]) {
      const trimmed = family.trim()
      const key = trimmed.toLocaleLowerCase()
      if (trimmed && !unique.has(key)) unique.set(key, trimmed)
    }
    return [...unique.values()].sort((left, right) => {
      if (left === 'monospace') return -1
      if (right === 'monospace') return 1
      return left.localeCompare(right)
    })
  }, [families, value])
  const normalizedQuery = query.trim()
  const visibleOptions = editing && normalizedQuery
    ? options.filter((family) => family.toLocaleLowerCase().includes(normalizedQuery.toLocaleLowerCase()))
    : options
  const exactOption = options.find((family) => family.toLocaleLowerCase() === normalizedQuery.toLocaleLowerCase())
  const typedValue = exactOption ?? normalizedQuery
  const customValue = editing && normalizedQuery && !exactOption
    ? normalizedQuery
    : ''
  const selectableValues = customValue ? [...visibleOptions, customValue] : visibleOptions

  useEffect(() => {
    setActiveIndex(-1)
    setEditing(false)
    setQuery('')
  }, [value])

  const openAll = () => {
    setActiveIndex(-1)
    setEditing(false)
    setOpen(true)
    setQuery('')
    input.current?.focus()
    input.current?.select()
  }

  const close = () => {
    setActiveIndex(-1)
    setEditing(false)
    setOpen(false)
    setQuery('')
  }

  const choose = (next: string) => {
    close()
    if (next !== value) onChange(next)
  }

  const moveActive = (direction: 1 | -1) => {
    if (!open) openAll()
    if (selectableValues.length === 0) return
    setActiveIndex((current) => {
      if (current < 0) return direction > 0 ? 0 : selectableValues.length - 1
      return (current + direction + selectableValues.length) % selectableValues.length
    })
  }

  return <div className="setting-field terminal-font-field" ref={root}>
    <label htmlFor="terminal-font-family">字体</label>
    <div className="terminal-font-control">
      <input
        aria-activedescendant={activeIndex >= 0 ? `terminal-font-option-${activeIndex}` : undefined}
        aria-autocomplete="list"
        aria-controls="terminal-font-options"
        aria-describedby="terminal-font-help"
        aria-expanded={open}
        aria-haspopup="listbox"
        autoComplete="off"
        id="terminal-font-family"
        onBlur={() => {
          if (editing && typedValue) choose(typedValue)
          else close()
        }}
        onChange={(event) => {
          setActiveIndex(-1)
          setEditing(true)
          setOpen(true)
          setQuery(event.target.value)
        }}
        onClick={() => {
          if (!open) openAll()
          else if (!editing) input.current?.select()
        }}
        onFocus={() => {
          if (!open) openAll()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            moveActive(1)
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            moveActive(-1)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            const next = activeIndex >= 0 ? selectableValues[activeIndex] : typedValue
            if (next) choose(next)
            else close()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            close()
          }
        }}
        ref={input}
        role="combobox"
        spellCheck={false}
        value={editing ? query : value}
      />
      <button
        aria-controls="terminal-font-options"
        aria-expanded={open}
        aria-label={open ? '收起字体列表' : '展开字体列表'}
        className="terminal-font-toggle"
        onClick={() => open ? close() : openAll()}
        onMouseDown={(event) => event.preventDefault()}
        tabIndex={-1}
        title={open ? '收起字体列表' : '展开字体列表'}
        type="button"
      ><ChevronDown /></button>
      {open ? <div aria-label="系统等宽字体" className="terminal-font-options" id="terminal-font-options" role="listbox">
      {visibleOptions.map((family, index) => {
        const selected = family.toLocaleLowerCase() === value.toLocaleLowerCase()
        return <button
          aria-selected={selected}
          className={index === activeIndex ? 'active' : ''}
          id={`terminal-font-option-${index}`}
          key={family}
          onClick={() => choose(family)}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setActiveIndex(index)}
          role="option"
          tabIndex={-1}
          type="button"
        ><span>{family}</span>{family === 'monospace' ? <small>系统默认</small> : null}{selected ? <span aria-hidden="true" className="selected-mark">✓</span> : null}</button>
      })}
      {customValue ? <button
        aria-selected="false"
        className={`terminal-font-custom ${activeIndex === visibleOptions.length ? 'active' : ''}`}
        id={`terminal-font-option-${visibleOptions.length}`}
        onClick={() => choose(customValue)}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => setActiveIndex(visibleOptions.length)}
        role="option"
        tabIndex={-1}
        type="button"
      >使用 <strong>“{customValue}”</strong></button> : null}
      {visibleOptions.length === 0 && !customValue ? <span className="terminal-font-empty">没有匹配的字体</span> : null}
      </div> : null}
    </div>
    <small className="setting-help" id="terminal-font-help">输入名称可过滤系统等宽字体，也可直接填写未列出的字体。</small>
  </div>
}

const terminalLineHeights = Array.from({ length: 11 }, (_, index) => 1 + index / 10)

function DownloadDirectoryInput({ backend, value, onChange }: { backend: Backend; value: string; onChange: (path: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => setDraft(value), [value])
  async function browse() {
    setBusy(true)
    setError('')
    try {
      const path = await backend.chooseDownloadFolder(draft)
      if (path) { setDraft(path); onChange(path) }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally { setBusy(false) }
  }
  return <div className="terminal-style-row">
    <div><label htmlFor="download-directory">指定目录</label><small className="setting-help" id="download-directory-help">填写本机文件夹的完整路径。留空或目录不可用时，会询问本次保存位置。</small></div>
    <div>
      <div className="settings-input-action">
        <input autoComplete="off" id="download-directory" aria-describedby="download-directory-help" title={draft} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== value) onChange(draft) }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
        <button aria-label="选择文件夹" title="选择文件夹" className="icon-button" type="button" disabled={busy} onClick={() => void browse()}><FolderOpen /></button>
      </div>
      {error ? <small role="alert">{error}</small> : null}
    </div>
  </div>
}

const settingsNavigation = [
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'terminal-style', label: '终端样式', icon: TerminalSquare },
  { id: 'terminal-background', label: '终端背景图', icon: ImageIcon },
  { id: 'terminal-behavior', label: '终端行为', icon: SlidersHorizontal },
  { id: 'tabs', label: 'Tab 行为', icon: PanelTopClose },
  { id: 'about', label: '关于 JumpAccess', icon: AppLogo },
  { id: 'debug', label: '开发调试', icon: Bug },
] as const

type SettingsSectionID = typeof settingsNavigation[number]['id']

function SettingsView({ backend, fontFamilies, hidden, onLicense, onOpenConfig, onSave, preferences, version, terminalStyleRequest }: { backend: Backend; fontFamilies: string[]; hidden: boolean; onLicense: () => void; onOpenConfig: () => void; onSave: (value: Preferences) => void; preferences: Preferences; version: string; terminalStyleRequest: number }) {
  // 本地编译默认版本为 dev；发布流程注入 tag 版本，包括预发布版本。
  const developmentBuild = version === 'dev'
  const navigation = settingsNavigation.filter(item => item.id !== 'debug' || developmentBuild)
  const [activeSection, setActiveSection] = useState<SettingsSectionID>(settingsNavigation[0].id)
  const scrollRef = useRef<HTMLDivElement>(null)
  const update = (patch: Partial<Preferences>) => onSave({ ...preferences, ...patch })
  useEffect(() => { if (terminalStyleRequest) scrollToSection('terminal-style') }, [terminalStyleRequest])

  function scrollToSection(sectionID: SettingsSectionID) {
    setActiveSection(sectionID)
    scrollRef.current?.querySelector<HTMLElement>(`#settings-${sectionID}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function syncActiveSection() {
    const scrollContainer = scrollRef.current
    if (!scrollContainer) return
    if (scrollContainer.scrollHeight > scrollContainer.clientHeight
      && scrollContainer.scrollTop + scrollContainer.clientHeight >= scrollContainer.scrollHeight - 8) {
      setActiveSection(navigation.at(-1)!.id)
      return
    }

    const threshold = scrollContainer.scrollTop + Math.min(64, Math.max(24, scrollContainer.clientHeight * .12))
    let nextSection: SettingsSectionID = navigation[0].id
    for (const { id } of navigation) {
      const section = scrollContainer.querySelector<HTMLElement>(`#settings-${id}`)
      if (section && section.offsetTop <= threshold) nextSection = id
    }
    setActiveSection(nextSection)
  }

  return <section className="full-pane settings-page" hidden={hidden}>
    <PageHeading eyebrow="桌面偏好" title="设置">
      <div className="settings-heading-actions">
        <div className="settings-content">
          <button className="button secondary" onClick={onOpenConfig}><FileCode2 />打开 config.toml</button>
        </div>
      </div>
    </PageHeading>
    <div className="settings-layout">
      <nav aria-label="设置导航" className="settings-nav">
        {navigation.map(({ icon: Icon, id, label }) => <button
          aria-controls={`settings-${id}`}
          aria-current={activeSection === id ? 'location' : undefined}
          key={id}
          onClick={() => scrollToSection(id)}
          type="button"
        ><Icon /><span>{label}</span></button>)}
      </nav>
      <div className="settings-scroll" data-testid="settings-scroll" onScroll={syncActiveSection} ref={scrollRef}>
        <div className="settings-content settings-stack">
          <section className="settings-card" id="settings-appearance">
            <div className="settings-card-title"><Palette /><div><h2>外观</h2><p>控制窗口、菜单与设置页的主题，终端内容使用独立配色。</p></div></div>
            <div className="segmented-control" aria-label="界面主题">
              {([['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']] as [ThemeMode, string][]).map(([mode, label]) => <button aria-pressed={preferences.theme === mode} className={preferences.theme === mode ? 'selected' : ''} key={mode} onClick={() => update({ theme: mode })}>{label}</button>)}
            </div>
          </section>
          <section className="settings-card" id="settings-terminal-style">
            <div className="settings-card-title"><TerminalSquare /><div><h2>终端样式</h2><p>设置终端配色、字体、行高、光标、滚动条和 SSH 状态栏。选择后自动保存并生效。</p></div></div>
            <Suspense fallback={<div className="terminal-preview-loading">正在加载终端预览…</div>}><TerminalPreview preferences={preferences} /></Suspense>
            <div className="terminal-style-fields">
              <TerminalSchemeSelect value={preferences.terminalColorScheme} onChange={(terminalColorScheme) => update({ terminalColorScheme })} />
              <TerminalFontInput families={fontFamilies} onChange={(terminalFontFamily) => update({ terminalFontFamily })} value={preferences.terminalFontFamily} />
              <div className="terminal-style-row"><label htmlFor="terminal-font-size">字号</label><select autoComplete="off" id="terminal-font-size" value={preferences.terminalFontSize} onChange={(event) => update({ terminalFontSize: Number(event.target.value) })}>{Array.from({ length: 24 }, (_, i) => i + 9).map((size) => <option key={size} value={size}>{size} px</option>)}</select></div>
              <div className="terminal-style-row">
                <div><label htmlFor="terminal-line-height">行高</label><small className="setting-help" id="terminal-line-height-help">相对于默认行高的倍数。</small></div>
                <select autoComplete="off" id="terminal-line-height" aria-describedby="terminal-line-height-help" value={preferences.terminalLineHeight} onChange={(event) => update({ terminalLineHeight: Number(event.target.value) })}>
                  {!terminalLineHeights.includes(preferences.terminalLineHeight) ? <option value={preferences.terminalLineHeight}>{preferences.terminalLineHeight} 倍</option> : null}
                  {terminalLineHeights.map((height) => <option key={height} value={height}>{height.toFixed(1)} 倍</option>)}
                </select>
              </div>
              <div className="terminal-style-row">
                <label htmlFor="terminal-cursor-style">光标样式</label>
                <div className="terminal-cursor-controls">
                  <select autoComplete="off" id="terminal-cursor-style" value={preferences.terminalCursorStyle} onChange={(event) => update({ terminalCursorStyle: event.target.value as TerminalCursorStyle })}><option value="block">方块</option><option value="bar">竖线</option><option value="underline">下划线</option><option value="quarter_block">底部方块（¼ 高）</option></select>
                  <div className="terminal-cursor-blink"><label htmlFor="terminal-cursor-blink">闪烁</label><button id="terminal-cursor-blink" type="button" aria-label="光标闪烁" role="switch" aria-checked={preferences.terminalCursorBlink} className={preferences.terminalCursorBlink ? 'switch on' : 'switch'} onClick={() => update({ terminalCursorBlink: !preferences.terminalCursorBlink })}><span /></button></div>
                </div>
              </div>
              <div className="terminal-style-row"><label htmlFor="terminal-scrollbar-visibility">显示滚动条</label><select autoComplete="off" id="terminal-scrollbar-visibility" value={preferences.terminalScrollbarVisibility} onChange={(event) => update({ terminalScrollbarVisibility: event.target.value as TerminalScrollbarVisibility })}><option value="always">始终显示</option><option value="active">仅活跃时显示</option><option value="hidden">隐藏</option></select></div>
              <div className="terminal-style-row"><div><label htmlFor="terminal-show-status-bar">显示 SSH 状态栏</label><small className="setting-help" id="terminal-show-status-bar-help">显示终端底部的连接状态和传输能力信息。</small></div><button id="terminal-show-status-bar" aria-label="显示 SSH 状态栏" aria-describedby="terminal-show-status-bar-help" type="button" role="switch" aria-checked={preferences.terminalShowStatusBar} className={preferences.terminalShowStatusBar ? 'switch on' : 'switch'} onClick={() => update({ terminalShowStatusBar: !preferences.terminalShowStatusBar })}><span /></button></div>
            </div>
          </section>
          <TerminalBackgroundSettings backend={backend} preferences={preferences} onChange={terminalBackground => update({ terminalBackground })} />
          <section className="settings-card" id="settings-terminal-behavior">
            <div className="settings-card-title"><SlidersHorizontal /><div><h2>终端行为</h2><p>控制 SSH 终端中的历史保留、鼠标、复制、粘贴与文件下载行为。</p></div></div>
            <div className="terminal-style-fields">
              <TerminalScrollbackInput value={preferences.terminalScrollbackLines} onChange={terminalScrollbackLines => update({ terminalScrollbackLines })} />
              <div className="terminal-style-row">
                <div><label htmlFor="terminal-right-click">鼠标右键</label><small className="setting-help" id="terminal-right-click-help">打开上下文菜单后，右键提供复制和粘贴操作。</small></div>
                <select autoComplete="off" id="terminal-right-click" aria-describedby="terminal-right-click-help" value={preferences.terminalRightClickAction} onChange={(event) => update({ terminalRightClickAction: event.target.value as TerminalRightClickAction })}><option value="paste">粘贴</option><option value="context_menu">打开上下文菜单</option></select>
              </div>
            </div>
            <div className="setting-row"><span><strong>多行粘贴警告</strong><small>检测到换行时，粘贴前显示内容预览并要求确认。</small></span><button aria-label="多行粘贴警告" role="switch" aria-checked={preferences.terminalWarnOnMultiLinePaste} className={preferences.terminalWarnOnMultiLinePaste ? 'switch on' : 'switch'} onClick={() => update({ terminalWarnOnMultiLinePaste: !preferences.terminalWarnOnMultiLinePaste })}><span /></button></div>
            <div className="setting-row"><span><strong>选中文本时按回车复制</strong><small id="terminal-copy-on-enter-help">按回车复制选中文本并取消选择，不向终端发送回车。</small></span><button aria-label="选中文本时按回车复制" aria-describedby="terminal-copy-on-enter-help" role="switch" aria-checked={preferences.terminalCopyOnEnter} className={preferences.terminalCopyOnEnter ? 'switch on' : 'switch'} onClick={() => update({ terminalCopyOnEnter: !preferences.terminalCopyOnEnter })}><span /></button></div>
            <div className="setting-row"><span><strong>全屏时隐藏工具栏</strong><small id="terminal-fullscreen-toolbar-help">关闭后，全屏保留 SSH 工具栏、传输进度和取消按钮。开启后可先退出全屏再操作。</small></span><button aria-label="全屏时隐藏工具栏" aria-describedby="terminal-fullscreen-toolbar-help" type="button" role="switch" aria-checked={preferences.terminalFullscreenHideToolbar} className={preferences.terminalFullscreenHideToolbar ? 'switch on' : 'switch'} onClick={() => update({ terminalFullscreenHideToolbar: !preferences.terminalFullscreenHideToolbar })}><span /></button></div>
            <div className="terminal-style-fields download-settings-fields">
              <div className="terminal-style-row">
                <div><label htmlFor="download-mode">下载保存位置</label><small className="setting-help" id="download-mode-help">用于 SSH 中的 sz 命令及下载按钮。记忆目录首次使用或失效时从系统下载目录开始，自动保存目录不可用时会询问。</small></div>
                <select autoComplete="off" id="download-mode" aria-describedby="download-mode-help" value={preferences.downloadMode} onChange={event => update({ downloadMode: event.target.value as Preferences['downloadMode'] })}>
                  <optgroup label="每次询问">
                    <option value="ask">从下载目录开始</option>
                    <option value="remember">从上次目录开始</option>
                  </optgroup>
                  <optgroup label="自动保存">
                    <option value="automatic">保存到下载目录</option>
                    <option value="custom">保存到指定目录</option>
                  </optgroup>
                </select>
              </div>
              {preferences.downloadMode === 'custom' ? <DownloadDirectoryInput backend={backend} value={preferences.downloadDirectory} onChange={downloadDirectory => update({ downloadDirectory })} /> : null}
            </div>
          </section>
          <section className="settings-card" id="settings-tabs">
            <div className="settings-card-title"><PanelTopClose /><div><h2>Tab 行为</h2><p>控制工作区 Tab 的打开位置、关闭入口和确认方式。</p></div></div>
            <div className="terminal-style-fields">
              <div className="terminal-style-row">
                <div><label htmlFor="new-tab-position">新 Tab 打开位置</label><small className="setting-help" id="new-tab-position-help">控制新 Tab 在标签栏中的插入位置。</small></div>
                <select autoComplete="off" id="new-tab-position" aria-describedby="new-tab-position-help" value={preferences.newTabPosition} onChange={(event) => update({ newTabPosition: event.target.value as Preferences['newTabPosition'] })}><option value="end">所有 Tab 的末尾</option><option value="after_current">当前 Tab 的右侧</option></select>
              </div>
            </div>
            <div className="setting-row"><span><strong>显示 Tab 关闭按钮</strong><small>隐藏后仍可使用鼠标中键关闭 Tab。</small></span><button aria-label="显示 Tab 关闭按钮" role="switch" aria-checked={preferences.showTabCloseButtons} className={preferences.showTabCloseButtons ? 'switch on' : 'switch'} onClick={() => update({ showTabCloseButtons: !preferences.showTabCloseButtons })}><span /></button></div>
            <div className="setting-row"><span><strong>关闭活动会话前确认</strong><small>避免误关正在运行的 SSH 终端。</small></span><button aria-label="关闭活动会话前确认" role="switch" aria-checked={preferences.confirmCloseActiveSession} className={preferences.confirmCloseActiveSession ? 'switch on' : 'switch'} onClick={() => update({ confirmCloseActiveSession: !preferences.confirmCloseActiveSession })}><span /></button></div>
          </section>
          <section className="settings-card about-settings-card" id="settings-about">
            <div className="settings-card-title about-settings-inline"><AppLogo labelled className="about-app-logo" /><div><h2>关于 JumpAccess</h2><p>Desktop · {version}</p></div><button className="button secondary small" onClick={onLicense}>查看许可证</button></div>
          </section>
          {developmentBuild ? <DeveloperSettings /> : null}
        </div>
      </div>
    </div>
  </section>
}

function Modal({ children, description, onClose, title, closeOnEscape = false, className = '' }: { children: ReactNode; description?: string; onClose: () => void; title: string; closeOnEscape?: boolean; className?: string }) {
  const titleID = `dialog-${title.replace(/\s/g, '-')}`
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleID} onKeyDown={(event) => {
    if (closeOnEscape && event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }}><button className="modal-close icon-button" aria-label="关闭" onClick={onClose}><X /></button><header><h2 id={titleID}>{title}</h2>{description ? <p>{description}</p> : null}</header>{children}</section></div>
}

function DisconnectSessionDialog({ onCancel, onConfirm, tab }: { onCancel: () => void; onConfirm: () => void; tab: SSHTab }) {
  return <Modal title="关闭 SSH Tab" description="连接会立即终止，该 Tab 也会从工作区移除。" onClose={onCancel}><div className="disconnect-session-summary"><span><Unplug /></span><div><strong>{tabTitle(tab)}</strong><small>{tab.descriptor.account || '未指定账号'}</small></div></div><div className="dialog-actions"><button className="button secondary" onClick={onCancel}>取消</button><button className="button destructive-confirm" onClick={onConfirm}><Unplug />关闭 Tab</button></div></Modal>
}

function LogoutProfileDialog({ onCancel, onConfirm, profile }: { onCancel: () => void; onConfirm: () => Promise<void>; profile: ProfileSummary }) {
  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function confirm() {
    setSubmitError('')
    setSubmitting(true)
    try {
      await onConfirm()
    } catch (reason) {
      setSubmitError(errorMessage(reason))
      setSubmitting(false)
    }
  }

  return <Modal title="退出登录" description="退出后，该 Profile 需要重新完成认证才能访问 JumpServer。" onClose={onCancel}>{submitError ? <div className="dialog-error" role="alert"><ShieldAlert /><span>{submitError}</span></div> : null}<div className="disconnect-session-summary"><span><LogOut /></span><div><strong>{profile.name}</strong><small>{profile.url}</small></div></div><p className="delete-profile-warning">将撤销并清除该 Profile 的本地 OAuth 登录状态；Profile 配置、Organization 和 Alias 会保留，现有 SSH 会话不会断开。</p><div className="dialog-actions"><button className="button secondary" disabled={submitting} onClick={onCancel}>取消</button><button aria-label={`确认退出 ${profile.name}`} className="button destructive-confirm" disabled={submitting} onClick={() => void confirm()}><LogOut />{submitting ? '退出中…' : '确认退出'}</button></div></Modal>
}

function DeleteProfileDialog({ onCancel, onConfirm, profile }: { onCancel: () => void; onConfirm: () => void; profile: ProfileSummary }) {
  return <Modal title="删除 Profile" description="此操作无法撤销。" onClose={onCancel}><div className="delete-profile-summary"><span><Trash2 /></span><div><strong>{profile.name}</strong><small>{profile.url}</small></div></div><p className="delete-profile-warning">将永久删除该 Profile 的 Server URL、Organization、全部 Alias 和本地 OAuth 凭据；如果存在活动 SSH 会话、SFTP 会话或传输，也会关闭连接并停止传输。JumpServer 上的资产和账号不会被删除。</p><div className="dialog-actions"><button className="button secondary" onClick={onCancel}>取消</button><button aria-label={`删除 ${profile.name} Profile`} className="button destructive-confirm" onClick={onConfirm}><Trash2 />确认删除</button></div></Modal>
}

function DeleteAliasDialog({ alias, onCancel, onConfirm }: { alias: Alias; onCancel: () => void; onConfirm: () => void }) {
  return <Modal title="删除 Alias" description="此操作无法撤销。" onClose={onCancel}><div className="delete-alias-summary"><span><Trash2 /></span><div><strong>{alias.name}</strong><small>Asset · {alias.asset}</small></div></div><p className="delete-profile-warning">只会删除当前 Profile 中的 Alias 映射；JumpServer 上的资产和账号不会被删除，已经建立的 SSH 会话也不会中断。</p><div className="dialog-actions"><button className="button secondary" onClick={onCancel}>取消</button><button aria-label={`确认删除 ${alias.name}`} className="button destructive-confirm" onClick={onConfirm}><Trash2 />确认删除</button></div></Modal>
}

function EditAliasDialog({ alias, asset, onCancel, onSave }: { alias: Alias; asset: Asset; onCancel: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(alias.name)
  const normalizedName = name.trim()
  const changed = normalizedName !== alias.name
  return <Modal title="编辑 Alias" description="重命名后仍会指向同一 Asset，并保留 Organization 和默认账号。" onClose={onCancel}><form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (normalizedName && changed) onSave(normalizedName) }}><div className="dialog-fields"><label>Alias 名称<input autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label><label>Asset<input autoComplete="off" disabled value={`${asset.name} · ${asset.id}`} /></label><label>默认账号<input autoComplete="off" disabled value={alias.account || '连接时询问'} /></label></div><div className="dialog-actions"><button className="button secondary" type="button" onClick={onCancel}>取消</button><button className="button primary" disabled={!normalizedName || !changed} type="submit">保存 Alias</button></div></form></Modal>
}

function AliasDialog({ asset, detail, onCancel, onEnsure, onSave }: { asset: Asset; detail?: AssetDetail; onCancel: () => void; onEnsure: () => Promise<AssetDetail>; onSave: (name: string, account: string) => void }) {
  const [name, setName] = useState('')
  const [account, setAccount] = useState('')
  useEffect(() => { if (!detail) void onEnsure() }, [detail, onEnsure])
  return <Modal title="创建 Alias" description="Alias 保存在当前 Profile，CLI 与 GUI 可共同使用。" onClose={onCancel}><form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (name.trim()) onSave(name.trim(), account) }}><div className="dialog-fields"><label>Alias 名称<input autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 production-web" /></label><label>Asset<input autoComplete="off" disabled value={`${asset.name} · ${asset.id}`} /></label><label>默认账号<select autoComplete="off" value={account} onChange={(event) => setAccount(event.target.value)}><option value="">连接时询问</option>{detail?.accounts.map((item) => <option key={item.id || item.username} value={item.id || item.username}>{accountLabel(item)}</option>)}</select></label></div><div className="dialog-actions"><button className="button secondary" type="button" onClick={onCancel}>取消</button><button className="button primary" disabled={!name.trim()} type="submit">保存 Alias</button></div></form></Modal>
}

function AccountDialog({ accounts, asset, onCancel, onChoose }: { accounts: Account[]; asset: Asset; onCancel: () => void; onChoose: (account: Account) => void }) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  return <Modal title="选择连接账号" description={`请选择本次连接 ${asset.name} 使用的 Account。`} onClose={onCancel} closeOnEscape>
    <div className="prompt-account-list">{accounts.map((account, index) => <button autoFocus={index === 0} ref={(node) => { buttons.current[index] = node }} key={account.id || account.username} onKeyDown={(event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      buttons.current[(index + (event.key === 'ArrowDown' ? 1 : accounts.length - 1)) % accounts.length]?.focus()
    }} onClick={() => onChoose(account)}><span className="account-icon"><KeyRound /></span><span><strong>{accountLabel(account)}</strong><small>{account.name || 'JumpServer 授权账号'}</small></span></button>)}</div>
    <div className="dialog-actions"><button className="button secondary" onClick={onCancel}>取消</button></div>
  </Modal>
}

type QuickResult = { key: string; asset: Asset; alias?: Alias; exact: boolean }

function QuickConnectDialog({ assets, catalog, search, details, detailError, onRetry, onCancel, onConnectAlias, onConnectAsset, query, setQuery }: {
  assets: Asset[]
  catalog: TagCatalog
  search: ReturnType<typeof parseAssetSearch>
  details: Record<string, AssetDetail>
  detailError: (asset: Asset) => string | undefined
  onRetry: (asset: Asset) => Promise<void>
  onCancel: () => void
  onConnectAlias: (asset: Asset, alias: Alias, protocol: 'ssh' | 'sftp') => Promise<void>
  onConnectAsset: (asset: Asset, protocol: 'ssh' | 'sftp') => Promise<void>
  query: string
  setQuery: (value: string) => void
}) {
  const [selection, setSelection] = useState({ query, key: '' })
  const [busy, setBusy] = useState(false)
  const connecting = useRef(false)
  const rows = useRef<(HTMLDivElement | null)[]>([])
  const results: QuickResult[] = []
  for (const asset of assets) {
    if (details[asset.id] && !supportsProtocol(details[asset.id], 'ssh') && !supportsProtocol(details[asset.id], 'sftp')) continue
    const match = matchAsset(asset, search.terms, catalog)
    if (!match) continue
    for (const alias of match.aliases) results.push({ key: `alias-${asset.id}-${alias.name}`, asset, alias, exact: match.exact })
    if (match.direct) results.push({ key: `asset-${asset.id}`, asset, exact: match.exact })
  }
  results.sort((a, b) => Number(b.exact) - Number(a.exact) || Number(!!b.alias) - Number(!!a.alias))
  const selectedIndex = Math.max(0, selection.query === query ? results.findIndex((item) => item.key === selection.key) : 0)
  const selected = results[selectedIndex]

  useEffect(() => {
    rows.current[selectedIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedIndex, selected?.key, query])

  function accountStatus(item: QuickResult): { label: string; available: boolean } {
    const detail = details[item.asset.id]
    if (!detail) return { label: detailError(item.asset) ? '账号与协议加载失败' : '加载账号与协议…', available: false }
    const binding = item.alias?.account
    const account = binding
      ? detail.accounts.find((account) => account.id === binding || account.username === binding)
      : detail.accounts.length === 1 ? detail.accounts[0] : undefined
    if (item.alias?.account && !account) return { label: '绑定账号不可用', available: false }
    if (!detail.accounts.length) return { label: '没有可用账号', available: false }
    if (!account) return { label: '连接时选择账号', available: true }
    const username = account.username || account.alias
    return { label: username ? `（${username}）` : '登录账号未提供', available: true }
  }

  function unavailable(item: QuickResult, protocol: 'ssh' | 'sftp'): string {
    const status = accountStatus(item)
    if (!status.available) return status.label
    return supportsProtocol(details[item.asset.id], protocol) ? '' : `未授权 ${protocol.toUpperCase()}`
  }

  async function connect(item: QuickResult, protocol: 'ssh' | 'sftp') {
    setSelection({ query, key: item.key })
    if (connecting.current || unavailable(item, protocol)) return
    connecting.current = true
    setBusy(true)
    try {
      if (item.alias) await onConnectAlias(item.asset, item.alias, protocol)
      else await onConnectAsset(item.asset, protocol)
    } finally {
      connecting.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    // 点击弹窗空白处后焦点可能回到 body，因此在捕获阶段处理整个弹窗的快捷键。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return
      const dialogs = document.querySelectorAll('[role="dialog"]')
      if (!dialogs[dialogs.length - 1]?.classList.contains('quick-connect-modal')) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') onCancel()
      else if (event.key === 'Enter') {
        if (!search.openQuote && selected && !event.repeat) void connect(selected, event.shiftKey ? 'sftp' : 'ssh')
      } else if (results.length) {
        const next = (selectedIndex + (event.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length
        setSelection({ query, key: results[next].key })
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  })

  return <Modal title="快速连接" className="quick-connect-modal" onClose={onCancel} closeOnEscape>
      <label className="quick-search"><Search /><input autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} autoFocus role="combobox" aria-label="搜索资产或别名" aria-description={searchDescription} title={searchDescription} aria-expanded="true" aria-haspopup="grid" aria-controls="quick-results" aria-activedescendant={selected ? `quick-result-${selectedIndex}` : undefined} aria-describedby="quick-keyboard-help" value={query} onChange={(event) => { setSelection({ query: event.target.value, key: '' }); setQuery(event.target.value) }} placeholder="名称、地址、Asset ID、Alias 或标签" /></label>
      {search.openQuote && <SearchQuoteHint />}
      <div className="quick-results" id="quick-results" role="grid" aria-label="连接目标" aria-busy={busy}>
        {results.map((item, index) => {
          const name = item.alias?.name || item.asset.name
          const status = accountStatus(item)
          return <div className="quick-result" role="row" aria-selected={index === selectedIndex} id={`quick-result-${index}`} ref={(node) => { rows.current[index] = node }} key={item.key} onClick={() => void connect(item, 'ssh')}>
            <div className="quick-result-body" role="gridcell">
              <span className="quick-icon">{item.alias ? <Tags /> : <Server />}</span>
              <span className="quick-result-text" title={[name, item.alias ? item.asset.name : '', item.asset.address, status.label].filter(Boolean).join(' ')}>
                <strong>{name}</strong>
                {item.alias ? <span className="quick-result-meta"> {item.asset.name}</span> : null}
                <span className="quick-result-meta"> {item.asset.address}</span>
                <span className="quick-result-meta"> {status.label}</span>
              </span>
              <TagSummary catalog={catalog} asset={item.asset} terms={search.terms} onlyMatches limit={1} />
            </div>
            <div className="quick-result-actions" role="gridcell">
              {(['ssh', 'sftp'] as const).map((protocol) => <button key={protocol} className="button secondary small" type="button" aria-label={`${name}：连接 ${protocol.toUpperCase()}`} title={unavailable(item, protocol) || `连接 ${protocol.toUpperCase()}`} disabled={busy || !!unavailable(item, protocol)} onFocus={() => setSelection({ query, key: item.key })} onClick={(event) => { event.stopPropagation(); void connect(item, protocol) }}>{protocol === 'ssh' ? <TerminalSquare /> : <FolderOpen />}{protocol.toUpperCase()}</button>)}
              {!details[item.asset.id] && detailError(item.asset) ? <button className="button secondary small" onClick={(event) => { event.stopPropagation(); void onRetry(item.asset) }}>重试</button> : null}
            </div>
          </div>
        })}
      </div>
      {results.length === 0 ? <div className="quick-empty" role="status"><Search />没有匹配结果</div> : null}
      <p className="quick-keyboard-help" id="quick-keyboard-help">{busy ? '正在准备连接…' : <>
        <span><kbd>↑↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> SSH</span>
        <span><kbd>Shift+Enter</kbd> SFTP</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </>}</p>
  </Modal>
}

function ProfileDialog({ onCancel, onSave }: { onCancel: () => void; onSave: (name: string, url: string) => Promise<void> }) {
  const [name, setName] = useState('')
  const [url, setURL] = useState('')
  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function submit() {
    setSubmitError('')
    setSubmitting(true)
    try {
      await onSave(name.trim(), url.trim())
    } catch (reason) {
      setSubmitError(errorMessage(reason))
      setSubmitting(false)
    }
  }

  function changeName(value: string) {
    setName(value)
    setSubmitError('')
  }

  function changeURL(value: string) {
    setURL(value)
    setSubmitError('')
  }

  return <Modal title="添加 Profile" description="为一个 JumpServer 站点创建本地连接上下文。" onClose={onCancel}><form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (name.trim() && url.trim() && !submitting) void submit() }}>{submitError ? <div className="dialog-error" role="alert"><ShieldAlert /><span>{submitError}</span></div> : null}<div className="dialog-fields"><label>名称<input autoComplete="off" autoFocus value={name} onChange={(event) => changeName(event.target.value)} placeholder="例如 office" /></label><label>JumpServer URL<input autoComplete="off" type="url" value={url} onChange={(event) => changeURL(event.target.value)} placeholder="https://jump.example.com" /></label></div><div className="dialog-actions"><button className="button secondary" disabled={submitting} type="button" onClick={onCancel}>取消</button><button className="button primary" disabled={!name.trim() || !url.trim() || submitting} type="submit">{submitting ? '添加中…' : '添加并登录'}</button></div></form></Modal>
}

function EditProfileDialog({ onCancel, onSave, profile }: { onCancel: () => void; onSave: (url: string) => Promise<void>; profile: ProfileSummary }) {
  const [url, setURL] = useState(profile.url)
  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const changed = url.trim() !== profile.url

  async function submit() {
    setSubmitError('')
    setSubmitting(true)
    try {
      await onSave(url.trim())
    } catch (reason) {
      setSubmitError(errorMessage(reason))
      setSubmitting(false)
    }
  }

  return <Modal title="编辑 Profile" description={`修改 ${profile.name} 的 JumpServer 地址。`} onClose={onCancel}><form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (url.trim() && changed && !submitting) void submit() }}>{submitError ? <div className="dialog-error" role="alert"><ShieldAlert /><span>{submitError}</span></div> : null}<div className="dialog-fields"><label>名称<input autoComplete="off" disabled value={profile.name} /></label><label>JumpServer URL<input autoComplete="off" autoFocus type="url" value={url} onChange={(event) => { setURL(event.target.value); setSubmitError('') }} /></label></div><p className="edit-profile-note"><ShieldAlert />修改 URL 会保留现有 Organization 和 Alias，但会清除旧的 OAuth 凭据，之后需要重新登录。</p><div className="dialog-actions"><button className="button secondary" disabled={submitting} type="button" onClick={onCancel}>取消</button><button className="button primary" disabled={!url.trim() || !changed || submitting} type="submit">{submitting ? '保存中…' : '保存'}</button></div></form></Modal>
}

function LoginDialog({ attempt, onCancel, onComplete }: { attempt: LoginAttempt; onCancel: () => void; onComplete: (callback: string) => void }) {
  const [callback, setCallback] = useState('')
  return <Modal title="完成浏览器登录" description={`浏览器已打开。完成 ${attempt.profile} 的授权后，粘贴 jms:// 回调链接，或浏览器地址栏中的完整确认页 URL（http:// 或 https://）。`} onClose={onCancel}><form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (callback.trim()) onComplete(callback.trim()) }}><div className="dialog-fields"><label>回调链接或确认页 URL<textarea autoComplete="off" autoFocus value={callback} onChange={(event) => setCallback(event.target.value)} placeholder={'jms://auth/callback?code=…&state=…\n或 https://jump.example.com/core/redirect/confirm/?next=…'} /></label></div><div className="dialog-actions"><button className="button secondary" type="button" onClick={onCancel}>取消</button><button className="button primary" disabled={!callback.trim()} type="submit">完成登录</button></div></form></Modal>
}

function HostKeyDialog({ onDecision, prompt }: { onDecision: (accepted: boolean) => void; prompt: HostKeyPrompt }) {
  return <Modal title="确认新的 SSH Gateway" description="这是首次连接此 Gateway。请通过可信渠道核对指纹。" onClose={() => onDecision(false)}><div className="warning-icon"><ShieldAlert /></div><div className="fingerprint-card"><span>{prompt.host}</span><code>{prompt.fingerprint}</code></div><div className="dialog-actions"><button className="button secondary" onClick={() => onDecision(false)}>拒绝</button><button className="button primary" onClick={() => onDecision(true)}><ShieldCheck />信任并连接</button></div></Modal>
}
