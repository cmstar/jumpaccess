import { defaultTerminalBackground, type TerminalBackground } from '../model/terminalBackground'
import type { NewTabPosition } from '../model/tabs'
import type { MCPBackend, MCPConfig, MCPStatus, MCPConnection, MCPLogPage } from './mcpTypes'
import type { SaveTagChange, TagCatalog, TagChange } from './tags'

export type ThemeMode = 'system' | 'light' | 'dark'
export type TerminalRightClickAction = 'paste' | 'context_menu'
export type TerminalCursorStyle = 'block' | 'bar' | 'underline' | 'quarter_block'
export type TerminalScrollbarVisibility = 'always' | 'active' | 'hidden'

export interface Preferences {
  terminalScrollbackLines: number
  mcpAutoStart: boolean
  downloadMode: 'ask' | 'automatic' | 'remember' | 'custom'
  downloadDirectory: string
  terminalBackground: TerminalBackground
  version: number
  theme: ThemeMode
  terminalFontFamily: string
  terminalFontSize: number
  terminalLineHeight: number
  terminalCursorStyle: TerminalCursorStyle
  terminalCursorBlink: boolean
  terminalScrollbarVisibility: TerminalScrollbarVisibility
  terminalShowStatusBar: boolean
  terminalFullscreenHideToolbar: boolean
  terminalColorScheme: string
  terminalRightClickAction: TerminalRightClickAction
  terminalWarnOnMultiLinePaste: boolean
  terminalCopyOnEnter: boolean
  confirmCloseActiveSession: boolean
  showTabCloseButtons: boolean
  newTabPosition: NewTabPosition
}

export type WorkspaceTabType = 'assets' | 'tags' | 'profiles' | 'settings' | 'mcp' | 'ssh' | 'sftp'

export interface WorkspaceTab {
  id: string
  type: WorkspaceTabType
  profile?: string
  organization?: string
  target?: string
  account?: string
  assetId?: string
  assetName?: string
  alias?: string
}

export interface Workspace {
  activeTabId: string
  tabs: WorkspaceTab[] | null
}

export interface AuthStatus {
  loggedIn: boolean
  expired: boolean
  refreshAvailable: boolean
  expiresAt: string
}

export interface ProfileSummary {
  name: string
  url: string
  organization: string
  aliasCount: number
  auth: AuthStatus
}

export interface BootstrapState {
  version: string
  currentProfile: string
  currentOrganization: string
  profiles: ProfileSummary[]
  preferences: Preferences
  workspace: Workspace
}

export interface Organization {
  id: string
  name: string
}

export interface Alias {
  name: string
  asset: string
  account: string
  organization: string
}

export interface Asset {
  id: string
  name: string
  address: string
  type: string
  category: string
  typeValue?: string
  categoryValue?: string
  aliases: Alias[]
}

export interface Account {
  id: string
  name: string
  alias: string
  username: string
}

export interface Protocol {
  name: string
  port: number
}

export interface AssetDetail extends Asset {
  accounts: Account[]
  protocols: Protocol[]
}

export interface AssetPage {
  count: number
  offset: number
  limit: number
  aliasCount: number
  results: Asset[]
}

export interface SessionState {
  id: string
  status: 'connecting' | 'active' | 'closed' | 'failed'
  title: string
  profile: string
  organization: string
  asset: string
  target?: string
  alias?: string
  assetId?: string
  assetName?: string
  account: string
  error: string
}

export interface SessionOutput {
  id: string
  data: string
  encoding?: 'base64'
  sequence?: number
}

export interface SFTPStartRequest {
  profile: string
  organization: string
  target: string
  account: string
  directory?: string
  sourceSSHSessionId?: string
}

export interface SFTPState extends SessionState {
  directory: string
  permissions?: { upload?: boolean; download?: boolean; delete?: boolean }
}

export interface SFTPEntry {
  name: string
  path: string
  type: 'file' | 'directory' | 'symlink'
  size: number
  modifiedAt: string
  permissions: string
}

export interface SFTPDirectory {
  path: string
  entries: SFTPEntry[]
}

export type SFTPConflictChoice = 'skip' | 'overwrite' | 'keep-both'
export type SFTPTransferStatus = 'queued' | 'running' | 'conflict' | 'completed' | 'failed' | 'cancelled' | 'skipped'

export interface SFTPTransferRequest {
  sessionId: string
  direction: 'upload' | 'download'
  sources: string[]
  destination: string
}

export interface SFTPTransfer {
  id: string
  batchId: string
  sessionId: string
  direction: 'upload' | 'download'
  name: string
  source: string
  destination: string
  status: SFTPTransferStatus
  transferred: number
  total: number
  error: string
  conflict?: { source: string; destination: string }
}

export interface SessionLatency {
  id: string
  milliseconds: number
  available: boolean
}

export interface HostKeyPrompt {
  id: string
  host: string
  fingerprint: string
}

export interface LoginAttempt {
  id: string
  profile: string
  expiresAt: string
}

export interface Backend {
  mcp?: MCPBackend
  acknowledgeSSHOutput?(id: string, sequence: number): Promise<void>
  zmodem?: import('./zmodemTypes').ZmodemBackend
  bootstrap(): Promise<BootstrapState>
  listOrganizations(profile: string): Promise<Organization[]>
  listAliases(profile: string, organization: string): Promise<Alias[]>
  listTags(): Promise<TagCatalog>
  changeTag: SaveTagChange
  listAssetsByIDs(profile: string, organization: string, ids: string[]): Promise<Asset[]>
  listAssets(request: { profile: string; organization: string; search: string; offset: number; limit: number }): Promise<AssetPage>
  getAsset(request: { profile: string; organization: string; asset: string }): Promise<AssetDetail>
  quickSearch(request: { profile: string; organization: string; query: string; limit: number }): Promise<Asset[]>
  addProfile(name: string, siteURL: string): Promise<void>
  updateProfileURL(name: string, siteURL: string): Promise<void>
  deleteProfile(name: string): Promise<void>
  useProfile(name: string): Promise<void>
  setOrganization(profile: string, organization: string): Promise<void>
  createAlias(request: { profile: string; asset: string; name: string; account: string }): Promise<Alias>
  deleteAlias(profile: string, name: string): Promise<void>
  renameAlias(request: { profile: string; currentName: string; newName: string }): Promise<Alias>
  setAliasAccount(request: { profile: string; name: string; account: string }): Promise<void>
  minimizeWindow(): Promise<void>
  ensureWindowVisible(): Promise<void>
  setWindowFullscreen(enabled: boolean): Promise<void>
  savePreferences(preferences: Preferences): Promise<void>
  chooseTerminalBackground(currentPath: string): Promise<string>
  chooseDownloadFolder(currentPath: string): Promise<string>
  readTerminalBackground(path: string): Promise<string>
  saveWorkspace(workspace: Workspace): Promise<void>
  getAuthStatus(profile: string): Promise<AuthStatus>
  refreshAuth(profile: string): Promise<AuthStatus>
  startLogin(profile: string): Promise<LoginAttempt>
  completeLogin(attemptID: string, callbackURL: string): Promise<AuthStatus>
  cancelLogin(attemptID: string): Promise<void>
  logout(profile: string): Promise<void>
  licenseText(): Promise<string>
  openConfig(): Promise<void>
  listMonospaceFonts(): Promise<string[]>
  startSSHSession(request: { profile: string; organization: string; target: string; account: string; columns: number; rows: number }): Promise<SessionState>
  listSSHSessions(): Promise<SessionState[]>
  writeSSHSession(id: string, data: string): Promise<void>
  resizeSSHSession(id: string, columns: number, rows: number): Promise<void>
  closeSSHSession(id: string): Promise<void>
  resolveSSHHostKey(id: string, accepted: boolean): Promise<void>
  onSessionState(handler: (event: SessionState) => void): () => void
  onSessionOutput(handler: (event: SessionOutput) => void): () => void
  onSessionLatency(handler: (event: SessionLatency) => void): () => void
  onHostKeyPrompt(handler: (event: HostKeyPrompt) => void): () => void
  startSFTPSession(request: SFTPStartRequest): Promise<SFTPState>
  listSFTPSessions(): Promise<SFTPState[]>
  closeSFTPSession(id: string): Promise<void>
  readSFTPDirectory(id: string, path: string): Promise<SFTPDirectory>
  homeSFTPDirectory(id: string): Promise<SFTPDirectory>
  makeSFTPDirectory(id: string, path: string): Promise<void>
  renameSFTPEntry(id: string, path: string, newName: string): Promise<void>
  removeSFTPEntries(id: string, paths: string[]): Promise<void>
  chooseSFTPUploadFiles(): Promise<string[]>
  chooseSFTPUploadDirectory(): Promise<string>
  chooseSFTPDownloadDirectory(): Promise<string>
  startSFTPTransfer(request: SFTPTransferRequest): Promise<SFTPTransfer[]>
  listSFTPTransfers(sessionId: string): Promise<SFTPTransfer[]>
  cancelSFTPTransfer(id: string): Promise<void>
  retrySFTPTransfer(id: string): Promise<SFTPTransfer>
  resolveSFTPConflict(id: string, choice: SFTPConflictChoice, applyToBatch: boolean): Promise<void>
  clearCompletedSFTPTransfers(sessionId: string): Promise<void>
  onSFTPState(handler: (event: SFTPState) => void): () => void
  onSFTPTransfer(handler: (event: SFTPTransfer) => void): () => void
  onQuitRequested(handler: () => void): () => void
  confirmQuit(): Promise<void>
}

type GoPreferences = {
  MCP: { AutoStart: boolean }
  Downloads: { Mode: Preferences['downloadMode']; Directory: string }
  Version: number
  Appearance: { Theme: ThemeMode }
  Terminal: { ScrollbackLines: number; Background: TerminalBackground; FontFamily: string; FontSize: number; ColorScheme: string; LineHeight: number; CursorStyle: TerminalCursorStyle; CursorBlink: boolean; ScrollbarVisibility: TerminalScrollbarVisibility; ShowStatusBar: boolean; FullscreenHideToolbar: boolean; RightClickAction: TerminalRightClickAction; WarnOnMultiLinePaste: boolean; CopyOnEnter: boolean }
  Tabs: { ConfirmCloseActiveSession: boolean; ShowCloseButtons: boolean; NewTabPosition: NewTabPosition }
}

type DesktopBinding = {
  GetMCPStatus(): Promise<MCPStatus>
  ListMCPConnections(): Promise<MCPConnection[]>
  ReadMCPLogs(cursor: number, limit: number): Promise<MCPLogPage>
  CloseMCPConnection(id: string, mode: string): Promise<MCPConnection>
  SaveMCPConfig(value: MCPConfig): Promise<MCPStatus>
  StartMCP(): Promise<MCPStatus>
  StopMCP(): Promise<MCPStatus>
  RestartMCP(): Promise<MCPStatus>
  GenerateMCPToken(): Promise<string>
  ChooseMCPTLSFile(kind: 'certificate' | 'key', currentPath: string): Promise<string>
  AcknowledgeSSHOutput(id: string, sequence: number): Promise<void>
  ProbeSSHTransferCommands(id: string): Promise<import('./zmodemTypes').TransferCapabilities>
  WriteSSHBinary(id: string, data: string): Promise<void>
  ChooseZmodemUploadFiles(id: string): Promise<import('./zmodemTypes').TransferFile[]>
  ChooseZmodemDownloadDirectory(id: string): Promise<string>
  CreateZmodemDownload(session: string, grant: string, name: string, size: number): Promise<import('./zmodemTypes').TransferFile>
  ReadZmodemFile(id: string): Promise<string>
  WriteZmodemFile(id: string, data: string): Promise<void>
  CloseZmodemFile(id: string, complete: boolean): Promise<void>
  EndZmodemTransfer(id: string): Promise<void>
  Bootstrap(): Promise<Omit<BootstrapState, 'preferences'> & { preferences: GoPreferences }>
  ListOrganizations(profile: string): Promise<Organization[]>
  ListAliases(profile: string, organization: string): Promise<Alias[]>
  ListTags(): Promise<TagCatalog>
  ChangeTag(change: TagChange): Promise<TagCatalog>
  ListAssetsByIDs(profile: string, organization: string, ids: string[]): Promise<Asset[]>
  ListAssets(request: Parameters<Backend['listAssets']>[0]): Promise<AssetPage>
  GetAsset(request: Parameters<Backend['getAsset']>[0]): Promise<AssetDetail>
  QuickSearch(request: Parameters<Backend['quickSearch']>[0]): Promise<Asset[]>
  AddProfile(name: string, siteURL: string): Promise<void>
  UpdateProfileURL(name: string, siteURL: string): Promise<void>
  DeleteProfile(name: string): Promise<void>
  UseProfile(name: string): Promise<void>
  SetOrganization(profile: string, organization: string): Promise<void>
  CreateAlias(request: Parameters<Backend['createAlias']>[0]): Promise<Alias>
  DeleteAlias(profile: string, name: string): Promise<void>
  RenameAlias(request: Parameters<Backend['renameAlias']>[0]): Promise<Alias>
  SetAliasAccount(request: Parameters<Backend['setAliasAccount']>[0]): Promise<void>
  MinimizeWindow(): Promise<void>
  EnsureWindowVisible(): Promise<void>
  SetWindowFullscreen(enabled: boolean): Promise<void>
  SavePreferences(preferences: GoPreferences): Promise<void>
  ChooseTerminalBackground(currentPath: string): Promise<string>
  ChooseDownloadFolder(currentPath: string): Promise<string>
  ReadTerminalBackground(path: string): Promise<string>
  SaveWorkspace(workspace: Workspace): Promise<void>
  GetAuthStatus(profile: string): Promise<AuthStatus>
  RefreshAuth(profile: string): Promise<AuthStatus>
  StartLogin(profile: string): Promise<LoginAttempt>
  CompleteLogin(attemptID: string, callbackURL: string): Promise<AuthStatus>
  CancelLogin(attemptID: string): Promise<void>
  Logout(profile: string): Promise<void>
  LicenseText(): Promise<string>
  OpenConfig(): Promise<void>
  ListMonospaceFonts(): Promise<string[]>
  StartSSHSession(request: Parameters<Backend['startSSHSession']>[0]): Promise<SessionState>
  ListSSHSessions(): Promise<SessionState[]>
  WriteSSHSession(id: string, data: string): Promise<void>
  ResizeSSHSession(id: string, columns: number, rows: number): Promise<void>
  CloseSSHSession(id: string): Promise<void>
  ResolveSSHHostKey(id: string, accepted: boolean): Promise<void>
  StartSFTPSession(request: SFTPStartRequest): Promise<SFTPState>
  ListSFTPSessions(): Promise<SFTPState[]>
  CloseSFTPSession(id: string): Promise<void>
  ReadSFTPDirectory(id: string, path: string): Promise<SFTPDirectory>
  HomeSFTPDirectory(id: string): Promise<SFTPDirectory>
  MakeSFTPDirectory(id: string, path: string): Promise<void>
  RenameSFTPEntry(id: string, path: string, newName: string): Promise<void>
  RemoveSFTPEntries(id: string, paths: string[]): Promise<void>
  ChooseSFTPUploadFiles(): Promise<string[]>
  ChooseSFTPUploadDirectory(): Promise<string>
  ChooseSFTPDownloadDirectory(): Promise<string>
  StartSFTPTransfer(request: SFTPTransferRequest): Promise<SFTPTransfer[]>
  ListSFTPTransfers(sessionId: string): Promise<SFTPTransfer[]>
  CancelSFTPTransfer(id: string): Promise<void>
  RetrySFTPTransfer(id: string): Promise<SFTPTransfer>
  ResolveSFTPConflict(id: string, choice: SFTPConflictChoice, applyToBatch: boolean): Promise<void>
  ClearCompletedSFTPTransfers(sessionId: string): Promise<void>
  ConfirmQuit(): Promise<void>
}

declare global {
  interface Window {
    // Wails 2 无边框窗口的边缘缩放状态；升级运行时时需核对该内部接口。
    wails?: { flags: { enableResize?: boolean; resizeEdge?: string; defaultCursor?: string } }
    go?: { main?: { desktopApp?: DesktopBinding } }
    runtime?: {
      EventsOnMultiple(eventName: string, callback: (event: unknown) => void, maxCallbacks: number): () => void
      Quit?(): void
      WindowMinimise?(): void
      WindowIsMaximised?(): Promise<boolean>
      WindowIsFullscreen?(): Promise<boolean>
      WindowIsMinimised?(): Promise<boolean>
      WindowToggleMaximise?(): void
      OnFileDrop?(callback: (x: number, y: number, paths: string[]) => void, useDropTarget: boolean): void
      OnFileDropOff?(): void
    }
  }
}

function binding(): DesktopBinding {
  const value = window.go?.main?.desktopApp
  if (!value) throw new Error('Wails 后端尚未连接，请从 JumpAccess 桌面应用打开此界面。')
  return value
}

function subscribe<T>(eventName: string, handler: (event: T) => void): () => void {
  if (!window.runtime) return () => undefined
  return window.runtime.EventsOnMultiple(eventName, (event) => handler(event as T), -1)
}

function toPreferences(value: GoPreferences): Preferences {
  return {
    mcpAutoStart: value.MCP?.AutoStart ?? false,
    downloadMode: value.Downloads.Mode,
    downloadDirectory: value.Downloads.Directory,
    version: value.Version,
    terminalBackground: value.Terminal.Background ?? { ...defaultTerminalBackground },
    theme: value.Appearance.Theme,
    terminalFontFamily: value.Terminal.FontFamily,
    terminalFontSize: value.Terminal.FontSize,
    terminalLineHeight: value.Terminal.LineHeight,
    terminalCursorStyle: value.Terminal.CursorStyle,
    terminalCursorBlink: value.Terminal.CursorBlink,
    terminalScrollbarVisibility: value.Terminal.ScrollbarVisibility,
    terminalShowStatusBar: value.Terminal.ShowStatusBar,
    terminalFullscreenHideToolbar: value.Terminal.FullscreenHideToolbar,
    terminalColorScheme: value.Terminal.ColorScheme,
    terminalRightClickAction: value.Terminal.RightClickAction,
    terminalWarnOnMultiLinePaste: value.Terminal.WarnOnMultiLinePaste,
    terminalCopyOnEnter: value.Terminal.CopyOnEnter,
    terminalScrollbackLines: value.Terminal.ScrollbackLines,
    confirmCloseActiveSession: value.Tabs.ConfirmCloseActiveSession,
    showTabCloseButtons: value.Tabs.ShowCloseButtons,
    newTabPosition: value.Tabs.NewTabPosition,
  }
}

function fromPreferences(value: Preferences): GoPreferences {
  return {
    MCP: { AutoStart: value.mcpAutoStart },
    Downloads: { Mode: value.downloadMode, Directory: value.downloadDirectory },
    Version: value.version,
    Appearance: {
      Theme: value.theme,
    },
    Terminal: {
      Background: value.terminalBackground,
      FontFamily: value.terminalFontFamily,
      FontSize: value.terminalFontSize,
      LineHeight: value.terminalLineHeight,
      CursorStyle: value.terminalCursorStyle,
      CursorBlink: value.terminalCursorBlink,
      ScrollbarVisibility: value.terminalScrollbarVisibility,
      ShowStatusBar: value.terminalShowStatusBar,
      FullscreenHideToolbar: value.terminalFullscreenHideToolbar,
      ColorScheme: value.terminalColorScheme,
      RightClickAction: value.terminalRightClickAction,
      WarnOnMultiLinePaste: value.terminalWarnOnMultiLinePaste,
      CopyOnEnter: value.terminalCopyOnEnter,
      ScrollbackLines: value.terminalScrollbackLines,
    },
    Tabs: {
      ConfirmCloseActiveSession: value.confirmCloseActiveSession,
      ShowCloseButtons: value.showTabCloseButtons,
      NewTabPosition: value.newTabPosition,
    },
  }
}

export const wailsBackend: Backend = {
  mcp: {
    connections: () => binding().ListMCPConnections(),
    logs: (cursor, limit) => binding().ReadMCPLogs(cursor, limit),
    closeConnection: (id, mode) => binding().CloseMCPConnection(id, mode),
    status: () => binding().GetMCPStatus(),
    saveConfig: value => binding().SaveMCPConfig(value),
    start: () => binding().StartMCP(),
    stop: () => binding().StopMCP(),
    restart: () => binding().RestartMCP(),
    generateToken: () => binding().GenerateMCPToken(),
    chooseTLSFile: (kind, currentPath) => binding().ChooseMCPTLSFile(kind, currentPath),
  },
  acknowledgeSSHOutput: (id, sequence) => binding().AcknowledgeSSHOutput(id, sequence),
  zmodem: {
    probeSSHTransferCommands: id => binding().ProbeSSHTransferCommands(id),
    writeSSHBinary: (id, data) => binding().WriteSSHBinary(id, data),
    chooseZmodemUploadFiles: id => binding().ChooseZmodemUploadFiles(id),
    chooseZmodemDownloadDirectory: id => binding().ChooseZmodemDownloadDirectory(id),
    createZmodemDownload: (session, grant, name, size) => binding().CreateZmodemDownload(session, grant, name, size),
    readZmodemFile: id => binding().ReadZmodemFile(id),
    writeZmodemFile: (id, data) => binding().WriteZmodemFile(id, data),
    closeZmodemFile: (id, complete) => binding().CloseZmodemFile(id, complete),
    endZmodemTransfer: id => binding().EndZmodemTransfer(id),
  },
  async bootstrap() {
    const state = await binding().Bootstrap()
    return { ...state, preferences: toPreferences(state.preferences) }
  },
  listOrganizations: (profile) => binding().ListOrganizations(profile),
  listTags: () => binding().ListTags(),
  changeTag: (change) => binding().ChangeTag(change),
  listAssets: (request) => binding().ListAssets(request),
  listAssetsByIDs: (profile, organization, ids) => binding().ListAssetsByIDs(profile, organization, ids),
  getAsset: (request) => binding().GetAsset(request),
  quickSearch: (request) => binding().QuickSearch(request),
  listAliases: (profile, organization) => binding().ListAliases(profile, organization),
  addProfile: (name, siteURL) => binding().AddProfile(name, siteURL),
  updateProfileURL: (name, siteURL) => binding().UpdateProfileURL(name, siteURL),
  deleteProfile: (name) => binding().DeleteProfile(name),
  useProfile: (name) => binding().UseProfile(name),
  setOrganization: (profile, organization) => binding().SetOrganization(profile, organization),
  createAlias: (request) => binding().CreateAlias(request),
  deleteAlias: (profile, name) => binding().DeleteAlias(profile, name),
  renameAlias: (request) => binding().RenameAlias(request),
  setAliasAccount: (request) => binding().SetAliasAccount(request),
  minimizeWindow: () => binding().MinimizeWindow(),
  ensureWindowVisible: () => binding().EnsureWindowVisible(),
  setWindowFullscreen: enabled => binding().SetWindowFullscreen(enabled),
  savePreferences: (preferences) => binding().SavePreferences(fromPreferences(preferences)),
  chooseTerminalBackground: (currentPath) => binding().ChooseTerminalBackground(currentPath),
  chooseDownloadFolder: (currentPath) => binding().ChooseDownloadFolder(currentPath),
  readTerminalBackground: (path) => binding().ReadTerminalBackground(path),
  saveWorkspace: (workspace) => binding().SaveWorkspace(workspace),
  getAuthStatus: (profile) => binding().GetAuthStatus(profile),
  refreshAuth: (profile) => binding().RefreshAuth(profile),
  startLogin: (profile) => binding().StartLogin(profile),
  completeLogin: (attemptID, callbackURL) => binding().CompleteLogin(attemptID, callbackURL),
  cancelLogin: (attemptID) => binding().CancelLogin(attemptID),
  logout: (profile) => binding().Logout(profile),
  licenseText: () => binding().LicenseText(),
  openConfig: () => binding().OpenConfig(),
  listMonospaceFonts: () => binding().ListMonospaceFonts(),
  startSSHSession: (request) => binding().StartSSHSession(request),
  listSSHSessions: () => binding().ListSSHSessions(),
  writeSSHSession: (id, data) => binding().WriteSSHSession(id, data),
  resizeSSHSession: (id, columns, rows) => binding().ResizeSSHSession(id, columns, rows),
  closeSSHSession: (id) => binding().CloseSSHSession(id),
  resolveSSHHostKey: (id, accepted) => binding().ResolveSSHHostKey(id, accepted),
  onSessionState: (handler) => subscribe('ssh:state', handler),
  onSessionOutput: (handler) => subscribe('ssh:output', handler),
  onSessionLatency: (handler) => subscribe('ssh:latency', handler),
  onHostKeyPrompt: (handler) => subscribe('ssh:host-key', handler),
  startSFTPSession: (request) => binding().StartSFTPSession(request),
  listSFTPSessions: () => binding().ListSFTPSessions(),
  closeSFTPSession: (id) => binding().CloseSFTPSession(id),
  readSFTPDirectory: (id, path) => binding().ReadSFTPDirectory(id, path),
  homeSFTPDirectory: (id) => binding().HomeSFTPDirectory(id),
  makeSFTPDirectory: (id, path) => binding().MakeSFTPDirectory(id, path),
  renameSFTPEntry: (id, path, newName) => binding().RenameSFTPEntry(id, path, newName),
  removeSFTPEntries: (id, paths) => binding().RemoveSFTPEntries(id, paths),
  chooseSFTPUploadFiles: () => binding().ChooseSFTPUploadFiles(),
  chooseSFTPUploadDirectory: () => binding().ChooseSFTPUploadDirectory(),
  chooseSFTPDownloadDirectory: () => binding().ChooseSFTPDownloadDirectory(),
  startSFTPTransfer: (request) => binding().StartSFTPTransfer(request),
  listSFTPTransfers: (id) => binding().ListSFTPTransfers(id),
  cancelSFTPTransfer: (id) => binding().CancelSFTPTransfer(id),
  retrySFTPTransfer: (id) => binding().RetrySFTPTransfer(id),
  resolveSFTPConflict: (id, choice, applyToBatch) => binding().ResolveSFTPConflict(id, choice, applyToBatch),
  clearCompletedSFTPTransfers: (id) => binding().ClearCompletedSFTPTransfers(id),
  onSFTPState: (handler) => subscribe('sftp:state', handler),
  onSFTPTransfer: (handler) => subscribe('sftp:transfer', handler),
  onQuitRequested: (handler) => subscribe('app:quit-requested', handler),
  confirmQuit: () => binding().ConfirmQuit(),
}
