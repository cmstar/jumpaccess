import { defaultTerminalBackground } from './model/terminalBackground'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import App from './App'
import appStyles from './App.css?inline'
import type { AssetDetail, AssetPage, Backend, BootstrapState, HostKeyPrompt, SessionLatency, SessionOutput, SessionState } from './lib/backend'
import type { ZmodemBackend } from './lib/zmodemTypes'
import { createPreviewBackend } from './lib/previewBackend'
import { Sentry, type Session } from 'zmodem.js'
import { decodeBytes, encodeBytes } from './lib/zmodem'

test('历史保留行数位于终端行为第一项，验证边界并保存 0 和 50000', async () => {
  const backend = createPreviewBackend()
  const save = vi.spyOn(backend, 'savePreferences')
  render(<App backend={backend} />)
  fireEvent.click(await screen.findByRole('button', { name: '打开设置' }))
  const input = screen.getByRole('spinbutton', { name: '历史保留行数' })
  expect(input).toHaveValue(10000)
  expect(input).toHaveAttribute('min', '0')
  expect(input).toHaveAttribute('max', '50000')
  expect(input.compareDocumentPosition(screen.getByLabelText('鼠标右键')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  for (const value of ['-1', '50001', '1.5', '']) {
    fireEvent.change(input, { target: { value } })
    fireEvent.blur(input)
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByText('请输入 0～50,000 之间的整数。')).toBeVisible()
  }
  for (const value of [0, 1, 50000]) {
    fireEvent.change(input, { target: { value: String(value) } })
    fireEvent.blur(input)
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ terminalScrollbackLines: value })))
  }
})

test('历史行数保存失败恢复最近成功值', async () => {
  const backend = createPreviewBackend()
  vi.spyOn(backend, 'savePreferences').mockRejectedValue(new Error('无法保存历史行数'))
  render(<App backend={backend} />)
  fireEvent.click(await screen.findByRole('button', { name: '打开设置' }))
  const input = screen.getByRole('spinbutton', { name: '历史保留行数' })
  fireEvent.change(input, { target: { value: '25000' } })
  fireEvent.blur(input)
  await screen.findByText('无法保存历史行数')
  expect(input).toHaveValue(10000)
})

test('SSH 切到设置或其他页面后继续消费输出，切回不重建或重放终端', async () => {
  let output!: (event: SessionOutput) => void
  const backend = makeBackend({ onSessionOutput: handler => { output = handler; return () => {} } })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalled())
  act(() => output({ id: 'session-1', data: 'before-switch' }))
  await waitFor(() => expect(terminalWrites).toContain('before-switch'))
  await user.click(screen.getByRole('tab', { name: '资产' }))
  const count = terminalOptions.length
  terminalWrites.length = 0
  act(() => output({ id: 'session-1', data: 'background-output' }))
  await waitFor(() => expect(terminalWrites).toContain('background-output'))
  terminalWrites.length = 0
  await user.click(screen.getByRole('tab', { name: /production-web/ }))
  expect(terminalOptions).toHaveLength(count)
  expect(terminalWrites).toEqual([])
})

test('建连返回前的输出等待终端挂载并解析后确认，不被字符缓存截断', async () => {
  let output!: (event: SessionOutput) => void
  let connected!: (session: SessionState) => void
  const acknowledgeSSHOutput = vi.fn().mockResolvedValue(undefined)
  const backend = makeBackend({
    acknowledgeSSHOutput,
    onSessionOutput: handler => { output = handler; return () => {} },
    startSSHSession: vi.fn(() => new Promise<SessionState>(resolve => { connected = resolve })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  const data = 'early'.repeat(220000)
  act(() => output({ id: 'early-session', data, sequence: 1 }))
  await act(async () => {})
  expect(acknowledgeSSHOutput).not.toHaveBeenCalled()
  await act(async () => connected({ id: 'early-session', status: 'active', title: 'prod-web-01', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }))
  await waitFor(() => expect(acknowledgeSSHOutput).toHaveBeenCalledWith('early-session', 1))
  expect(terminalWrites).toContain(data)
})

test.each(['Enter', 'toolbar'])('%s 重连复用原终端，提前到达的新输出追加在旧内容之后', async trigger => {
  let output!: (event: SessionOutput) => void
  let state!: (event: SessionState) => void
  let connected!: (session: SessionState) => void
  const live: SessionState = { id: 'first', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }
  const acknowledgeSSHOutput = vi.fn().mockResolvedValue(undefined)
  const backend = makeBackend({
    acknowledgeSSHOutput,
    onSessionOutput: handler => { output = handler; return () => {} },
    onSessionState: handler => { state = handler; return () => {} },
    startSSHSession: vi.fn().mockResolvedValueOnce(live).mockImplementation(() => new Promise<SessionState>(resolve => { connected = resolve })),
  })
  terminalWrites.length = 0
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await screen.findByRole('button', { name: '重新连接' })
  act(() => output({ id: live.id, data: 'keep-before-reconnect\r\n' }))
  await waitFor(() => expect(terminalWrites).toContain('keep-before-reconnect\r\n'))
  const instances = terminalOptions.length
  if (trigger === 'Enter') {
    act(() => state({ ...live, status: 'closed' }))
    act(() => terminalKeyHandlers.at(-1)?.(new KeyboardEvent('keydown', { key: 'Enter' })))
  } else {
    await user.click(screen.getByRole('button', { name: '重新连接' }))
  }
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledTimes(2))
  act(() => output({ id: 'second', data: 'early-welcome\r\n', sequence: 1 }))
  await act(async () => {})
  expect(acknowledgeSSHOutput).not.toHaveBeenCalled()
  await act(async () => connected({ ...live, id: 'second' }))
  await waitFor(() => expect(acknowledgeSSHOutput).toHaveBeenCalledWith('second', 1))
  act(() => output({ id: 'second', data: 'new-shell> ' }))
  expect(terminalOptions).toHaveLength(instances)
  expect(terminalWrites.join('')).toMatch(/keep-before-reconnect[\s\S]*Connection closed\.[\s\S]*Reconnecting \.\.\.[\s\S]*early-welcome[\s\S]*new-shell>/)
  expect(terminalWrites.filter(text => text.includes('keep-before-reconnect'))).toHaveLength(1)
  await user.click(screen.getByRole('tab', { name: '资产' }))
  await user.click(screen.getByRole('tab', { name: /production-web/ }))
  expect(terminalOptions).toHaveLength(instances)
})

test('连续重连失败保留原终端，每次都追加重连与断连提示并允许再试', async () => {
  let output!: (event: SessionOutput) => void
  let state!: (event: SessionState) => void
  const live: SessionState = { id: 'first', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }
  const backend = makeBackend({
    onSessionOutput: handler => { output = handler; return () => {} },
    onSessionState: handler => { state = handler; return () => {} },
    startSSHSession: vi.fn().mockResolvedValueOnce(live).mockRejectedValueOnce(new Error('offline-1')).mockRejectedValueOnce(new Error('offline-2')).mockResolvedValue({ ...live, id: 'last' }),
  })
  terminalWrites.length = 0
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  act(() => output({ id: live.id, data: 'valuable-output\r\n' }))
  await waitFor(() => expect(terminalWrites).toContain('valuable-output\r\n'))
  const instances = terminalOptions.length
  act(() => state({ ...live, status: 'closed' }))
  for (let attempt = 1; attempt <= 3; attempt++) {
    act(() => terminalKeyHandlers.at(-1)?.(new KeyboardEvent('keydown', { key: 'Enter' })))
    await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledTimes(attempt + 1))
    if (attempt < 3) await screen.findByText(`offline-${attempt}`)
  }
  await waitFor(() => expect(screen.getByRole('button', { name: '重新连接' })).toBeEnabled())
  expect(terminalOptions).toHaveLength(instances)
  expect(terminalWrites.join('').match(/Reconnecting \.\.\./g)).toHaveLength(3)
  expect(terminalWrites.join('').match(/Connection closed\./g)).toHaveLength(3)
  expect(terminalWrites.filter(text => text.includes('valuable-output'))).toHaveLength(1)
})

test.each(['restored', 'failed', 'active'])('%s Tab 没有 SSH 输出时重连清掉旧连接提示', async initial => {
  let output!: (event: SessionOutput) => void
  const live: SessionState = { id: 'first', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }
  const startSSHSession = vi.fn()
  if (initial === 'failed') startSSHSession.mockRejectedValueOnce(new Error('offline'))
  if (initial === 'active') startSSHSession.mockResolvedValueOnce(live)
  startSSHSession.mockResolvedValue({ ...live, id: 'next' })
  const backend = makeBackend({
    startSSHSession,
    onSessionOutput: handler => { output = handler; return () => {} },
    ...(initial === 'restored' ? { bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      workspace: { activeTabId: 'ssh-restored', tabs: [{ id: 'ssh-restored', type: 'ssh', profile: 'production', organization: 'org-1', target: 'production-web', account: 'account-1', alias: 'production-web', assetId: 'asset-1', assetName: 'prod-web-01' }] },
    }) } : {}),
  })
  render(<App backend={backend} />)
  if (initial !== 'restored') await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await screen.findByLabelText('production-web SSH 终端')
  if (initial !== 'active') await waitFor(() => expect(terminalState.screens.at(-1)?.join('')).toContain('Connection closed.'))
  else await waitFor(() => expect(screen.getByRole('button', { name: '重新连接' })).toBeEnabled())
  const instances = terminalOptions.length
  if (initial === 'active') await userEvent.click(screen.getByRole('button', { name: '重新连接' }))
  else act(() => terminalKeyHandlers.at(-1)?.(new KeyboardEvent('keydown', { key: 'Enter' })))
  await waitFor(() => expect(startSSHSession).toHaveBeenCalledTimes(initial === 'restored' ? 1 : 2))
  await waitFor(() => expect(screen.getByRole('button', { name: '重新连接' })).toBeEnabled())
  act(() => output({ id: 'next', data: 'welcome\r\nnew-shell> ' }))
  const screenText = terminalState.screens.at(-1)?.join('')
  expect(screenText).toContain('Reconnecting ...')
  expect(screenText).toContain('welcome\r\nnew-shell> ')
  expect(screenText).not.toContain('Connection closed.')
  expect(screenText).not.toContain('Press Enter to reconnect')
  expect(terminalOptions).toHaveLength(instances + 1)
})

test('从未收到 SSH 输出时连续重试失败只留下本次连接提示', async () => {
  const backend = makeBackend({ startSSHSession: vi.fn().mockRejectedValue(new Error('offline')) })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(terminalState.screens.at(-1)?.join('')).toContain('Connection closed.'))
  for (let attempt = 1; attempt <= 3; attempt++) {
    act(() => terminalKeyHandlers.at(-1)?.(new KeyboardEvent('keydown', { key: 'Enter' })))
    await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledTimes(attempt + 1))
    await waitFor(() => expect(terminalState.screens.at(-1)?.join('')).toContain('Connection closed.'))
    const text = terminalState.screens.at(-1)!.join('')
    expect(text.match(/Connection closed\./g)).toHaveLength(1)
    expect(text.match(/Reconnecting \.\.\./g)).toHaveLength(1)
  }
})

test.each([false, true])('旧输出解析完才建立新连接，等待期间关闭 Tab=%s', async close => {
  let output!: (event: SessionOutput) => void
  let state!: (event: SessionState) => void
  const live: SessionState = { id: 'first', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }
  const backend = makeBackend({
    onSessionOutput: handler => { output = handler; return () => {} },
    onSessionState: handler => { state = handler; return () => {} },
    startSSHSession: vi.fn().mockResolvedValueOnce(live).mockResolvedValue({ ...live, id: 'next' }),
  })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '重新连接' })).toBeEnabled())
  await waitFor(() => expect(screen.getByLabelText('production-web SSH 终端')).toBeInTheDocument())
  const callbacks: Array<() => void> = []
  terminalState.parseCallbacks = callbacks
  try {
    act(() => output({ id: live.id, data: '\x1b[>c' }))
    act(() => state({ ...live, status: 'closed' }))
    act(() => terminalKeyHandlers.at(-1)?.(new KeyboardEvent('keydown', { key: 'Enter' })))
    await act(async () => {})
    expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
    if (close) {
      await userEvent.click(screen.getByRole('button', { name: '关闭 production-web Tab' }))
      await userEvent.click(await screen.findByRole('button', { name: '关闭 Tab' }))
    }
    await act(async () => { while (callbacks.length) callbacks.shift()!() })
    expect(backend.startSSHSession).toHaveBeenCalledTimes(close ? 1 : 2)
  } finally {
    terminalState.parseCallbacks = undefined
  }
})

test('MCP 自动启动在配置页顶部独立保存，不保存表单草稿或改变运行状态', async () => {
  const backend = createPreviewBackend()
  const save = vi.spyOn(backend, 'savePreferences')
  const saveConfig = vi.spyOn(backend.mcp!, 'saveConfig')
  const start = vi.spyOn(backend.mcp!, 'start')
  const stop = vi.spyOn(backend.mcp!, 'stop')
  render(<App backend={backend} />)
  fireEvent.click(await screen.findByRole('button', { name: '打开 MCP 模块' }))
  fireEvent.click(screen.getByRole('tab', { name: '配置' }))
  const toggle = await screen.findByRole('switch', { name: '随应用启动 MCP' })
  await waitFor(() => expect(toggle).toBeEnabled())
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  const form = screen.getByRole('form', { name: 'MCP 配置' })
  expect(form.contains(toggle)).toBe(false)
  expect(toggle.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.change(screen.getByLabelText('MCP 端口'), { target: { value: '39288' } })
  fireEvent.click(toggle)
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ mcpAutoStart: true })))
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByText('未保存')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '重置' }))
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(screen.queryByText('未保存')).not.toBeInTheDocument()
  fireEvent.click(toggle)
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ mcpAutoStart: false })))
  expect(saveConfig).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
})

test('MCP 自动启动偏好保存失败会还原开关', async () => {
  const backend = createPreviewBackend()
  vi.spyOn(backend, 'savePreferences').mockRejectedValue(new Error('无法保存启动偏好'))
  render(<App backend={backend} />)
  fireEvent.click(await screen.findByRole('button', { name: '打开 MCP 模块' }))
  fireEvent.click(screen.getByRole('tab', { name: '配置' }))
  const toggle = await screen.findByRole('switch', { name: '随应用启动 MCP' })
  await waitFor(() => expect(toggle).toBeEnabled())
  fireEvent.click(toggle)
  await screen.findByText('无法保存启动偏好')
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('未打开 MCP 模块时也提示自动启动失败', async () => {
  const backend = createPreviewBackend()
  vi.spyOn(backend.mcp!, 'logs').mockImplementation(async cursor => ({ lines: cursor ? [] : [{ sequence: 1, time: '2026-10-18T00:00:00Z', event: 'auto_start_failed', instance: '', severity: 'ERROR', detail: 1, text: 'MCP 自动启动失败，请检查配置后手动启动。' }], nextCursor: 1, hasMore: false, gap: false }))
  render(<App backend={backend} />)
  expect(await screen.findByRole('status')).toHaveTextContent('MCP 自动启动失败')
  expect(screen.queryByRole('tab', { name: 'Agent MCP' })).not.toBeInTheDocument()
})

test('标题栏标签管理为独立单例，退出登录后仍能编辑并持久化工作区', async () => {
  const backend = createPreviewBackend({ scenario: 'empty' })
  const save = vi.spyOn(backend, 'saveWorkspace')
  render(<App backend={backend} />)
  const open = await screen.findByRole('button', { name: '打开标签管理' })
  fireEvent.click(open)
  fireEvent.click(open)
  expect(screen.getAllByRole('tab', { name: '标签管理' })).toHaveLength(1)
  expect(await screen.findByRole('button', { name: '新建标签' })).toBeVisible()
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ activeTabId: 'system:tags', tabs: expect.arrayContaining([{ type: 'tags', id: 'system:tags' }]) })))
  fireEvent.click(screen.getByRole('button', { name: '关闭 标签管理 Tab' }))
  expect(screen.queryByRole('tab', { name: '标签管理' })).not.toBeInTheDocument()
})

test('资产详情编辑后更新列表和搜索，激活窗口时同步其他入口写入的标签', async () => {
  const backend = createPreviewBackend({ scenario: 'ready' })
  const change = vi.spyOn(backend, 'changeTag')
  render(<App backend={backend} />)
  const row = within(await screen.findByTestId('asset-row-7f3c91bd'))
  expect(await row.findByText('用途: Order API')).toBeVisible()
  const detail = within(screen.getByRole('complementary', { name: '资产详情' }))
  expect(detail.getByText('Order API')).toBeVisible()
  fireEvent.click(detail.getByRole('button', { name: '编辑用途' }))
  fireEvent.change(detail.getByLabelText('用途 的值'), { target: { value: 'Billing API' } })
  fireEvent.click(detail.getByRole('button', { name: '保存' }))
  expect(await row.findByText('用途: Billing API')).toBeVisible()
  expect(change).toHaveBeenCalledWith(expect.objectContaining({
    action: 'set', assetId: '7f3c91bd', profile: 'office', organization: 'org-dev', tagId: 'usage', values: ['Billing API'],
  }))
  const input = screen.getByRole('searchbox')
  fireEvent.change(input, { target: { value: '重点关注 ops "Billing API' } })
  expect(screen.getByText(/双引号尚未闭合/)).toBeVisible()
  await waitFor(() => expect(screen.getAllByTestId(/^asset-row-/)).toHaveLength(1))
  await backend.changeTag({ action: 'remove', assetId: '7f3c91bd', tagId: 'usage', revision: (await backend.listTags()).revision })
  fireEvent.focus(window)
  expect(await screen.findByText('没有符合条件的资产')).toBeVisible()
})

test('检索末页最后一台资产的标签移除后回到有效页面', async () => {
  let revision = 1
  const backend = makeBackend({
    listTags: vi.fn(async () => ({ revision, definitions: [], records: {} })),
    listAssets: vi.fn(async ({ search, offset }) => ({
      ...assetPage, offset, count: search ? (revision === 1 ? 101 : 100) : 1,
      results: offset === 0 ? assetPage.results : revision === 1 ? [{ ...assetPage.results[0], id: 'last' }] : [],
    })),
    getAsset: vi.fn(async ({ asset }) => ({ ...assetDetail, id: asset })),
  })
  render(<App backend={backend} />)
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '生产' } })
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }))
  await screen.findByTestId('asset-row-last')
  revision++
  fireEvent.focus(window)
  expect(await screen.findByTestId('asset-row-asset-1')).toBeVisible()
  expect(screen.queryByRole('button', { name: '上一页' })).toBeNull()
})

test('MCP 从独立快捷入口打开单例 Tab，关闭 Tab 不停止服务', async () => {
  const backend = createPreviewBackend()
  const stop = vi.spyOn(backend.mcp!, 'stop')
  render(<App backend={backend} />)
  const open = await screen.findByRole('button', { name: '打开 MCP 模块' })
  expect(open.textContent).toBe('')
  expect(open.querySelector('.status-indicator')).toHaveClass('offline')
  fireEvent.click(open); fireEvent.click(open)
  expect(screen.getAllByRole('tab', { name: 'Agent MCP' })).toHaveLength(1)
  expect(screen.getByLabelText('Agent MCP 工作区')).toBeVisible()
  await waitFor(() => expect(screen.getByRole('button', { name: '启动' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '启动' }))
  await waitFor(() => expect(open.querySelector('.status-indicator')).not.toHaveClass('offline'))
  fireEvent.click(screen.getByRole('button', { name: '关闭 Agent MCP Tab' }))
  expect(stop).not.toHaveBeenCalled()
  fireEvent.click(open)
  expect(screen.getAllByRole('tab', { name: 'Agent MCP' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '停止' }))
  const confirmation = await screen.findByRole('dialog', { name: '停止 MCP 服务？' })
  expect(stop).not.toHaveBeenCalled()
  fireEvent.click(within(confirmation).getByRole('button', { name: '停止服务' }))
  await waitFor(() => expect(open.querySelector('.status-indicator')).toHaveClass('offline'))
  expect(stop).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '打开设置' }))
  expect(within(screen.getByRole('navigation', { name: '设置导航' })).queryByRole('button', { name: 'Agent MCP' })).not.toBeInTheDocument()
})

test.each(([
  { alias: true, direction: 'upload' },
  { alias: false, direction: 'upload' },
  { alias: true, direction: 'download' },
  { alias: false, direction: 'download' },
] as const).flatMap(item => [true, false].map(showStatusBar => ({ ...item, showStatusBar }))))('SSH 完成提示标明来源并跨 Tab 显示：alias=$alias，direction=$direction，showStatusBar=$showStatusBar', async ({ alias, direction, showStatusBar }) => {
  let output!: (event: SessionOutput) => void
  let save!: () => void
  let remote: Session | undefined
  const id = 'session-download-notice'
  const peer = new Sentry({
    to_terminal: () => {}, on_retract: () => {},
    sender: bytes => output({ id, encoding: 'base64', data: encodeBytes(bytes) }),
    on_detect: detection => {
      remote = detection.confirm()
      if (direction === 'upload') {
        remote.on('offer', offer => { void offer.accept({ on_input: () => {} }) })
        remote.start()
      }
    },
  })
  const zmodem: ZmodemBackend = {
    probeSSHTransferCommands: vi.fn().mockResolvedValue({ checked: true, upload: true, download: true }),
    writeSSHBinary: vi.fn(async (_id, data) => { peer.consume(decodeBytes(data)) }),
    chooseZmodemUploadFiles: vi.fn().mockResolvedValue([{ id: 'file', name: 'empty.txt', path: '/uploads/empty.txt', size: 0 }]),
    chooseZmodemDownloadDirectory: vi.fn().mockResolvedValue('grant'),
    createZmodemDownload: vi.fn().mockResolvedValue({ id: 'file', name: 'empty.txt', path: '/downloads/empty.txt', size: 0 }),
    readZmodemFile: vi.fn(), writeZmodemFile: vi.fn(),
    closeZmodemFile: vi.fn().mockImplementation(() => new Promise<void>(resolve => { save = resolve })),
    endZmodemTransfer: vi.fn().mockResolvedValue(undefined),
  }
  const active: SessionState = { id, status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }
  const backend = makeBackend({ bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, preferences: { ...bootstrapState.preferences, terminalShowStatusBar: showStatusBar } }), zmodem, getAsset: vi.fn().mockResolvedValue({ ...assetDetail, accounts: [assetDetail.accounts[0]] }), startSSHSession: vi.fn().mockResolvedValueOnce(active).mockResolvedValueOnce({ ...active, id: 'other-session' }), onSessionOutput: handler => { output = handler; return () => {} } })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  const aliasButton = '使用 production-web 连接'
  const assetButton = 'prod-web-01：连接 SSH'
  await user.click(await screen.findByRole('button', { name: alias ? aliasButton : assetButton }))
  await screen.findByLabelText('下载文件（ZMODEM）')
  const sourceTab = screen.getByRole('tab', { selected: true })
  act(() => {
    const header = '**\x18B00000000000000\r\n\x11'
    if (direction === 'upload') peer.consume(new TextEncoder().encode(header))
    else output({ id, encoding: 'base64', data: btoa(header) })
  })
  await waitFor(() => expect(remote).toBeDefined())
  if (direction === 'download') await act(async () => {
    const transfer = await remote!.send_offer({ name: 'empty.txt', size: 0 })
    await transfer!.end()
    await remote!.close()
  })
  await waitFor(() => expect(zmodem.closeZmodemFile).toHaveBeenCalledWith('file', true))
  const progress = screen.getByRole('region', { name: 'SSH 文件传输' })
  expect(progress.closest('.terminal-header')).not.toBeNull()
  expect(within(progress).getByRole('progressbar')).toBeInTheDocument()
  expect(within(progress).getByRole('button', { name: '取消传输' })).toBeDisabled()
  if (showStatusBar) expect(document.querySelector('.terminal-statusbar')).not.toHaveTextContent('取消传输')
  else expect(document.querySelector('.terminal-statusbar')).not.toBeInTheDocument()
  const notices = within(screen.getByLabelText('应用提示'))
  const name = alias ? 'production-web' : 'prod-web-01'
  const message = `${name} ${direction === 'upload' ? '上传完成' : '下载完成'}：empty.txt`
  expect(notices.queryByRole('status')).not.toBeInTheDocument()
  await user.click(screen.getByRole('tab', { name: /资产/ }))
  await user.click(await screen.findByRole('button', { name: alias ? assetButton : aliasButton }))
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledTimes(2))
  expect(sourceTab).toHaveAttribute('aria-selected', 'false')
  await act(async () => save())
  expect(await notices.findByText(message)).toBeVisible()
  await user.click(sourceTab)
  expect(notices.getAllByText(message)).toHaveLength(1)
})

test('SSH 传输按钮在断开按钮之前，切换 Tab 不重复处理传输握手', async () => {
  let output!: (event: SessionOutput) => void
  let resolveDirectory!: (value: string) => void
  const zmodem: ZmodemBackend = {
    probeSSHTransferCommands: vi.fn().mockResolvedValue({ checked: true, upload: true, download: true }),
    writeSSHBinary: vi.fn().mockResolvedValue(undefined),
    chooseZmodemUploadFiles: vi.fn().mockResolvedValue([]),
    chooseZmodemDownloadDirectory: vi.fn().mockImplementation(() => new Promise(resolve => { resolveDirectory = resolve })),
    createZmodemDownload: vi.fn(), readZmodemFile: vi.fn(), writeZmodemFile: vi.fn(), closeZmodemFile: vi.fn(),
    endZmodemTransfer: vi.fn().mockResolvedValue(undefined),
  }
  const active: SessionState = { id: 'session-zmodem', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }
  const backend = makeBackend({ zmodem, startSSHSession: vi.fn().mockResolvedValue(active), onSessionOutput: handler => { output = handler; return () => {} } })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  const upload = await screen.findByLabelText('上传文件（ZMODEM）')
  const download = screen.getByLabelText('下载文件（ZMODEM）')
  const buttons = upload.closest('.terminal-toolbar-actions')!.querySelectorAll('button')
  const disconnect = screen.getByRole('button', { name: '断开 production-web SSH 连接' })
  const reconnect = screen.getByRole('button', { name: '重新连接' })
  expect(Array.from(buttons).slice(-4)).toEqual([upload, download, reconnect, disconnect])
  expect(reconnect.previousElementSibling).toHaveClass('terminal-action-separator')
  const session = await vi.mocked(backend.startSSHSession).mock.results[0].value
  act(() => output({ id: session.id, encoding: 'base64', data: btoa('**\x18B00000000000000\r\n\x11') }))
  await waitFor(() => expect(zmodem.chooseZmodemDownloadDirectory).toHaveBeenCalledTimes(1))
  expect(upload).toBeDisabled()
  await user.click(screen.getByRole('tab', { name: /资产/ }))
  await user.click(screen.getByRole('tab', { name: /production-web/ }))
  expect(zmodem.chooseZmodemDownloadDirectory).toHaveBeenCalledTimes(1)
  expect(terminalWrites.join('')).not.toContain('B00000000000000')
  act(() => resolveDirectory(''))
  await waitFor(() => expect(screen.getByLabelText('上传文件（ZMODEM）')).toBeEnabled())
})

const { terminalKeyHandlers, terminalOptions, terminalOscHandlers, terminalState, terminalWrites } = vi.hoisted(() => ({
  terminalKeyHandlers: [] as Array<(event: KeyboardEvent) => boolean>,
  terminalOptions: [] as Array<Record<string, unknown>>,
  terminalOscHandlers: new Map<number, (data: string) => boolean | Promise<boolean>>(),
  terminalState: {
    inputs: [] as string[],
    pasted: [] as string[],
    selection: '',
    selectionHandler: undefined as (() => void) | undefined,
    parseCallbacks: undefined as Array<() => void> | undefined,
    screens: [] as string[][],
  },
  terminalWrites: [] as string[],
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    screen: string[] = []
    constructor(public options: Record<string, unknown>) { terminalOptions.push(options); terminalState.screens.push(this.screen) }
    cols = 120
    rows = 34
    buffer = { normal: { cursorY: 0, baseY: 0, getLine: () => undefined }, active: { type: 'normal' } }
    parser = {
      registerOscHandler: (ident: number, handler: (data: string) => boolean | Promise<boolean>) => {
        terminalOscHandlers.set(ident, handler)
        return { dispose: () => terminalOscHandlers.delete(ident) }
      },
    }
    loadAddon() {}
    open() {}
    write(value: string, parsed?: () => void) {
      terminalWrites.push(value)
      this.screen.push(value)
      if (parsed && terminalState.parseCallbacks) terminalState.parseCallbacks.push(parsed)
      else parsed?.()
    }
    reset() {}
    focus() {}
    getSelection() { return terminalState.selection }
    hasSelection() { return terminalState.selection.length > 0 }
    input(value: string) { terminalState.inputs.push(value) }
    paste(value: string) { terminalState.pasted.push(value) }
    dispose() {}
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    onSelectionChange(handler: () => void) { terminalState.selectionHandler = handler; return { dispose() {} } }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { terminalKeyHandlers.push(handler) }
  },
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))

const bootstrapState: BootstrapState = {
  version: '0.1.0',
  currentProfile: 'production',
  currentOrganization: 'org-1',
  profiles: [{
    name: 'production',
    url: 'https://jump.example.test',
    organization: 'org-1',
    aliasCount: 2,
    auth: { loggedIn: true, expired: false, refreshAvailable: true, expiresAt: '2026-08-29T12:00:00Z' },
  }],
  preferences: {
    terminalBackground: { ...defaultTerminalBackground },
    version: 6,
    theme: 'light',
    terminalFontFamily: 'JetBrains Mono',
    terminalFontSize: 13,
    terminalLineHeight: 1,
    terminalCursorStyle: 'block',
    terminalCursorBlink: true,
    terminalScrollbarVisibility: 'active',
    terminalShowStatusBar: true,
    terminalFullscreenHideToolbar: true,
    terminalColorScheme: 'nord',
    terminalRightClickAction: 'paste',
    terminalWarnOnMultiLinePaste: true,
    terminalScrollbackLines: 10000, terminalCopyOnEnter: true, downloadMode: 'ask', downloadDirectory: '',
    confirmCloseActiveSession: true,
    showTabCloseButtons: true,
    newTabPosition: 'end',
    mcpAutoStart: false,
  },
  workspace: { activeTabId: 'system:assets', tabs: [{ id: 'system:assets', type: 'assets' }] },
}

const assetPage: AssetPage = {
  count: 1,
  offset: 0,
  limit: 100,
  aliasCount: 2,
  results: [{
    id: 'asset-1',
    name: 'prod-web-01',
    address: '10.0.0.1',
    type: 'Linux',
    category: 'Host',
    aliases: [
      { name: 'production-web', asset: 'asset-1', account: 'account-1', organization: 'org-1' },
      { name: 'web-any', asset: 'asset-1', account: '', organization: 'org-1' },
    ],
  }],
}

const assetDetail: AssetDetail = {
  ...assetPage.results[0],
  accounts: [
    { id: 'account-1', name: 'deploy', alias: '', username: 'deploy' },
    { id: 'account-2', name: 'ops', alias: '', username: 'ops' },
  ],
  protocols: [{ name: 'ssh', port: 22 }],
}

function makeBackend(overrides: Partial<Backend> = {}): Backend {
  const session: SessionState = {
    id: 'session-1', status: 'connecting', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }
  return {
    bootstrap: vi.fn().mockResolvedValue(bootstrapState),
    listOrganizations: vi.fn().mockResolvedValue([{ id: 'org-1', name: '研发中心' }]),
    listAssets: vi.fn().mockResolvedValue(assetPage),
    listTags: vi.fn().mockResolvedValue({ revision: 0, records: {}, definitions: [] }),
    changeTag: vi.fn(),
    listAssetsByIDs: vi.fn().mockResolvedValue([]),
    listAliases: vi.fn().mockResolvedValue([]),
    getAsset: vi.fn().mockResolvedValue(assetDetail),
    quickSearch: vi.fn().mockResolvedValue(assetPage.results),
    addProfile: vi.fn().mockResolvedValue(undefined),
    updateProfileURL: vi.fn().mockResolvedValue(undefined),
    deleteProfile: vi.fn().mockResolvedValue(undefined),
    useProfile: vi.fn().mockResolvedValue(undefined),
    setOrganization: vi.fn().mockResolvedValue(undefined),
    createAlias: vi.fn().mockResolvedValue(assetPage.results[0].aliases[0]),
    deleteAlias: vi.fn().mockResolvedValue(undefined),
    renameAlias: vi.fn().mockResolvedValue(assetPage.results[0].aliases[0]),
    setAliasAccount: vi.fn().mockResolvedValue(undefined),
    minimizeWindow: vi.fn().mockResolvedValue(undefined),
    ensureWindowVisible: vi.fn().mockResolvedValue(undefined),
    setWindowFullscreen: vi.fn().mockResolvedValue(undefined),
    savePreferences: vi.fn().mockResolvedValue(undefined),
    saveWorkspace: vi.fn().mockResolvedValue(undefined),
    getAuthStatus: vi.fn().mockResolvedValue(bootstrapState.profiles[0].auth),
    refreshAuth: vi.fn().mockResolvedValue(bootstrapState.profiles[0].auth),
    startLogin: vi.fn().mockResolvedValue({ id: 'login-1', profile: 'production', expiresAt: '2026-08-29T12:00:00Z' }),
    completeLogin: vi.fn().mockResolvedValue(bootstrapState.profiles[0].auth),
    cancelLogin: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
    licenseText: vi.fn().mockResolvedValue('MIT License'),
    chooseTerminalBackground: vi.fn().mockResolvedValue(''),
    chooseDownloadFolder: vi.fn().mockResolvedValue(''),
    readTerminalBackground: vi.fn().mockRejectedValue(new Error('图片不可用')),
    openConfig: vi.fn().mockResolvedValue(undefined),
    listMonospaceFonts: vi.fn().mockResolvedValue([]),
    startSSHSession: vi.fn().mockResolvedValue(session),
    listSSHSessions: vi.fn().mockResolvedValue([]),
    writeSSHSession: vi.fn().mockResolvedValue(undefined),
    resizeSSHSession: vi.fn().mockResolvedValue(undefined),
    closeSSHSession: vi.fn().mockResolvedValue(undefined),
    startSFTPSession: vi.fn().mockResolvedValue({ id: 'sftp-1', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', assetId: 'asset-1', assetName: 'prod-web-01', account: 'account-1', directory: '/home/deploy', error: '' }),
    listSFTPSessions: vi.fn().mockResolvedValue([]), closeSFTPSession: vi.fn().mockResolvedValue(undefined),
    readSFTPDirectory: vi.fn().mockResolvedValue({ path: '/home/deploy', entries: [] }), homeSFTPDirectory: vi.fn().mockResolvedValue({ path: '/home/deploy', entries: [] }),
    makeSFTPDirectory: vi.fn().mockResolvedValue(undefined), renameSFTPEntry: vi.fn().mockResolvedValue(undefined), removeSFTPEntries: vi.fn().mockResolvedValue(undefined),
    chooseSFTPUploadFiles: vi.fn().mockResolvedValue([]), chooseSFTPUploadDirectory: vi.fn().mockResolvedValue(''), chooseSFTPDownloadDirectory: vi.fn().mockResolvedValue(''),
    startSFTPTransfer: vi.fn().mockResolvedValue([]), listSFTPTransfers: vi.fn().mockResolvedValue([]), cancelSFTPTransfer: vi.fn().mockResolvedValue(undefined), retrySFTPTransfer: vi.fn().mockResolvedValue(undefined), resolveSFTPConflict: vi.fn().mockResolvedValue(undefined), clearCompletedSFTPTransfers: vi.fn().mockResolvedValue(undefined),
    onSFTPState: vi.fn().mockReturnValue(() => undefined), onSFTPTransfer: vi.fn().mockReturnValue(() => undefined), onQuitRequested: vi.fn().mockReturnValue(() => undefined), confirmQuit: vi.fn().mockResolvedValue(undefined),
    resolveSSHHostKey: vi.fn().mockResolvedValue(undefined),
    onSessionState: vi.fn().mockReturnValue(() => undefined),
    onSessionOutput: vi.fn().mockReturnValue(() => undefined),
    onSessionLatency: vi.fn().mockReturnValue(() => undefined),
    onHostKeyPrompt: vi.fn().mockReturnValue(() => undefined),
    ...overrides,
  }
}

test.each(['ssh', 'sftp'] as const)('%s Tab 悬停按自己的 Profile 和组织显示名称，恢复后也不展示账号 ID', async (type) => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, workspace: {
      activeTabId: 'system:assets', tabs: [{ id: 'system:assets', type: 'assets' }, {
        id: 'restored', type, profile: 'staging', organization: 'org-1',
        target: 'asset-1', assetId: 'asset-1', assetName: 'restored-server', account: 'account-1',
      }],
    } }),
    listOrganizations: vi.fn(async (profile) => [{ id: 'org-1', name: profile === 'staging' ? '测试中心' : '研发中心' }]),
    getAsset: vi.fn(async (request) => ({ ...assetDetail, accounts: [{
      id: 'account-1', name: request.profile === 'staging' ? '部署账号' : '生产账号', username: 'deploy', alias: '',
    }] })),
  })
  render(<App backend={backend} />)
  const tab = await screen.findByRole('tab', { name: 'restored-server' })
  fireEvent.mouseEnter(tab)
  await waitFor(() => expect(tab).toHaveAttribute('title', expect.stringContaining('Organization: 测试中心')))
  expect(tab).toHaveAttribute('title', expect.stringContaining('Account: 部署账号'))
  expect(tab.getAttribute('title')).not.toMatch(/org-1|account-1|生产账号|研发中心/)
  expect(backend.getAsset).toHaveBeenCalledWith({ profile: 'staging', organization: 'org-1', asset: 'asset-1' })
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  expect(backend.startSFTPSession).not.toHaveBeenCalled()
})

test('Tab 名称查询失败时不退回 ID，再次悬停重试并复用成功结果', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, workspace: { activeTabId: 'restored', tabs: [{
      id: 'restored', type: 'ssh', profile: 'staging', organization: 'org-2',
      target: 'asset-2', assetId: 'asset-2', assetName: 'restored-server', account: 'account-3',
    }] } }),
    listOrganizations: vi.fn(async (profile) => {
      if (profile === 'staging') throw new Error('offline')
      return [{ id: 'org-1', name: '研发中心' }]
    }),
    getAsset: vi.fn(async (request) => {
      if (request.profile === 'staging') throw new Error('offline')
      return assetDetail
    }),
  })
  render(<App backend={backend} />)
  const tab = await screen.findByRole('tab', { name: 'restored-server' })
  await waitFor(() => expect(backend.listOrganizations).toHaveBeenCalledWith('staging'))
  await waitFor(() => expect(tab).toHaveAttribute('title', expect.stringContaining('Account: 名称暂不可用')))
  expect(tab.getAttribute('title')).not.toMatch(/org-2|account-3/)
  vi.mocked(backend.listOrganizations).mockResolvedValue([{ id: 'org-2', name: '运维中心' }])
  vi.mocked(backend.getAsset).mockResolvedValue({ ...assetDetail, id: 'asset-2', accounts: [{ id: 'account-3', name: '', username: 'ops', alias: '' }] })
  fireEvent.mouseEnter(tab)
  await waitFor(() => expect(tab).toHaveAttribute('title', expect.stringContaining('Organization: 运维中心')))
  await waitFor(() => expect(tab).toHaveAttribute('title', expect.stringContaining('Account: ops')))
  const calls = [vi.mocked(backend.listOrganizations).mock.calls.length, vi.mocked(backend.getAsset).mock.calls.length]
  fireEvent.mouseLeave(tab)
  fireEvent.mouseEnter(tab)
  expect([vi.mocked(backend.listOrganizations).mock.calls.length, vi.mocked(backend.getAsset).mock.calls.length]).toEqual(calls)
})

test('恢复空工作区时显示起始页而不自动创建资产 Tab', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      workspace: { activeTabId: '', tabs: [] },
    }),
  })

  render(<App backend={backend} />)

  expect(await screen.findByRole('heading', { name: '开始使用 JumpAccess' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '资产' })).not.toBeInTheDocument()
})

test('后端返回 null tabs 时按空工作区启动', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      workspace: { activeTabId: '', tabs: null } as unknown as BootstrapState['workspace'],
    }),
  })

  render(<App backend={backend} />)

  expect(await screen.findByRole('heading', { name: '开始使用 JumpAccess' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('没有可用 Profile 时启动后自动打开 Profile 页面', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      currentProfile: '',
      currentOrganization: '',
      profiles: [],
    }),
  })

  render(<App backend={backend} />)

  expect(await screen.findByRole('heading', { name: 'Profile' })).toBeInTheDocument()
  expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tab', { name: '资产' })).toHaveAttribute('aria-selected', 'false')
  const profileButton = screen.getByRole('button', { name: '打开 Profile，认证状态：未选择 Profile，需要登录' })
  expect(profileButton.querySelector('.profile-status-icon .auth-indicator')).toHaveClass('offline')
  expect(screen.queryByRole('button', { name: /^认证状态：/ })).not.toBeInTheDocument()
})

test.each(['成功', '刷新失败', '状态加载失败'])('刷新认证期间禁用按钮并旋转图标，%s后恢复', async (outcome) => {
  let resolveRefresh!: () => void
  let rejectRefresh!: (reason: Error) => void
  let resolveBootstrap!: () => void
  let rejectBootstrap!: (reason: Error) => void
  const backend = makeBackend({
    refreshAuth: vi.fn(() => new Promise<BootstrapState['profiles'][number]['auth']>((resolve, reject) => {
      resolveRefresh = () => resolve(bootstrapState.profiles[0].auth)
      rejectRefresh = reject
    })),
    bootstrap: vi.fn().mockResolvedValueOnce(bootstrapState).mockImplementation(() => new Promise((resolve, reject) => {
      resolveBootstrap = () => resolve(bootstrapState)
      rejectBootstrap = reject
    })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: /^打开 Profile/ }))
  await user.click(screen.getByRole('button', { name: '刷新认证' }))

  const busy = screen.getByRole('button', { name: '刷新中…' })
  expect(busy).toBeDisabled()
  expect(busy.querySelector('svg')).toHaveClass('spin')
  await user.click(busy)
  expect(backend.refreshAuth).toHaveBeenCalledTimes(1)
  expect(backend.refreshAuth).toHaveBeenCalledWith('production')
  expect(screen.queryByText('production 认证刷新成功')).not.toBeInTheDocument()

  if (outcome === '刷新失败') await act(async () => rejectRefresh(new Error('认证刷新失败')))
  else {
    await act(async () => resolveRefresh())
    expect(screen.getByRole('button', { name: '刷新中…' })).toBeDisabled()
    if (outcome === '状态加载失败') await act(async () => rejectBootstrap(new Error('状态加载失败')))
    else await act(async () => resolveBootstrap())
  }
  const ready = await screen.findByRole('button', { name: '刷新认证' })
  expect(ready).toBeEnabled()
  expect(ready.querySelector('svg')).not.toHaveClass('spin')
  if (outcome === '成功') {
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('production 认证刷新成功')
  } else {
    expect(screen.getByRole('alert')).toHaveTextContent(outcome === '刷新失败' ? '认证刷新失败' : '状态加载失败')
    expect(screen.queryByText('production 认证刷新成功')).not.toBeInTheDocument()
  }
})

test('刷新认证状态按 Profile 独立保存，切换 Tab 后仍保持忙碌', async () => {
  let finish!: () => void
  const state = { ...bootstrapState, profiles: [...bootstrapState.profiles, { ...bootstrapState.profiles[0], name: 'staging' }] }
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue(state),
    refreshAuth: vi.fn(() => new Promise<BootstrapState['profiles'][number]['auth']>(resolve => { finish = () => resolve(state.profiles[0].auth) })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: /^打开 Profile/ }))
  const card = (name: string) => within(screen.getByRole('heading', { name }).closest('article')!)
  await user.click(card('production').getByRole('button', { name: '刷新认证' }))
  expect(card('staging').getByRole('button', { name: '刷新认证' })).toBeEnabled()
  await user.click(screen.getByRole('tab', { name: '资产' }))
  await user.click(screen.getByRole('tab', { name: 'Profile' }))
  const busy = card('production').getByRole('button', { name: '刷新中…' })
  expect(busy).toBeDisabled()
  expect(busy.querySelector('svg')).toHaveClass('spin')
  await act(async () => finish())
  expect(card('production').getByRole('button', { name: '刷新认证' })).toBeEnabled()
})

test('当前 Profile 未登录时启动后自动打开 Profile 页面', async () => {
  const listOrganizations = vi.fn().mockRejectedValue(new Error('login required for profile "production"; run jumpctl auth login'))
  const listAssets = vi.fn().mockRejectedValue(new Error('login required for profile "production"; run jumpctl auth login'))
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      profiles: bootstrapState.profiles.map((item) => ({
        ...item,
        auth: { loggedIn: false, expired: false, refreshAvailable: false, expiresAt: '' },
      })),
    }),
    listOrganizations,
    listAssets,
  })

  render(<App backend={backend} />)

  expect(await screen.findByRole('heading', { name: 'Profile' })).toBeInTheDocument()
  expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tab', { name: '资产' })).toHaveAttribute('aria-selected', 'false')
  expect(listOrganizations).not.toHaveBeenCalled()
  expect(listAssets).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('Tab 快捷键从搜索框双向循环、跟随拖动排序并恢复焦点', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  const assetsTab = await screen.findByRole('tab', { name: '资产' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await user.click(assetsTab)
  const input = document.querySelector<HTMLInputElement>('.asset-pane input')!
  input.focus()
  fireEvent.keyDown(input, { key: 'Tab', ctrlKey: true })
  const profileTab = screen.getByRole('tab', { name: 'Profile' })
  expect(profileTab).toHaveAttribute('aria-selected', 'true')
  await waitFor(() => expect(profileTab).toHaveFocus())
  fireEvent.keyDown(profileTab, { key: 'Tab', ctrlKey: true, shiftKey: true })
  expect(assetsTab).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true })
  expect(screen.getByRole('tab', { name: '设置' })).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
  expect(assetsTab).toHaveAttribute('aria-selected', 'true')

  const dataTransfer = { getData: () => 'system:profiles', setData: vi.fn() }
  fireEvent.dragStart(profileTab, { dataTransfer })
  fireEvent.dragOver(assetsTab, { dataTransfer })
  fireEvent.drop(assetsTab, { dataTransfer })
  fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true })
  expect(profileTab).toHaveAttribute('aria-selected', 'true')
  await waitFor(() => expect(backend.saveWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ activeTabId: 'system:profiles' })))
})

test('Tab 快捷键不显示按钮焦点框，普通 Tab 和方向导航仍保留焦点提示', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, workspace: {
      activeTabId: 'system:profiles',
      tabs: [{ id: 'system:assets', type: 'assets' }, { id: 'system:profiles', type: 'profiles' }],
    } }),
  })
  const user = userEvent.setup()
  render(<><style>{appStyles}</style><App backend={backend} /></>)
  const assetsTab = await screen.findByRole('tab', { name: '资产' })
  const profileTab = screen.getByRole('tab', { name: 'Profile' })
  const cycleToAssets = async () => {
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
    fireEvent.keyUp(window, { key: 'Tab', ctrlKey: true })
    await waitFor(() => expect(assetsTab).toHaveFocus())
    expect(assetsTab).toHaveStyle({ outline: 'none' })
  }
  await cycleToAssets()
  fireEvent.keyDown(assetsTab, { key: 'Control', ctrlKey: true })
  expect(assetsTab).toHaveStyle({ outline: 'none' })
  // Home 的目标仍是当前标签，也应恢复键盘导航提示。
  fireEvent.keyDown(assetsTab, { key: 'Home' })
  expect(assetsTab).toHaveFocus()
  expect(assetsTab).not.toHaveStyle({ outline: 'none' })
  fireEvent.keyDown(assetsTab, { key: 'ArrowRight' })
  expect(profileTab).toHaveFocus()
  expect(profileTab).not.toHaveStyle({ outline: 'none' })
  await cycleToAssets()
  await user.tab()
  await user.tab({ shift: true })
  expect(assetsTab).toHaveFocus()
  expect(assetsTab).not.toHaveStyle({ outline: 'none' })
  await user.click(profileTab)
  await cycleToAssets()
  await user.click(profileTab)
  await user.click(assetsTab)
  expect(assetsTab).not.toHaveStyle({ outline: 'none' })
})

test('Tab 快捷键在 SSH 全屏中先恢复窗口，失败或弹窗期间不切换', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  const host = await screen.findByLabelText('production-web SSH 终端')
  const remote = vi.fn()
  host.addEventListener('keydown', remote)
  fireEvent.keyDown(host, { key: 'F11' })
  await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('terminal-fullscreen'))
  vi.mocked(backend.setWindowFullscreen).mockRejectedValueOnce(new Error('退出全屏失败'))
  fireEvent.keyDown(host, { key: 'Tab', ctrlKey: true })
  await screen.findByText('退出全屏失败')
  expect(screen.getByLabelText('production-web SSH 终端')).toBe(host)
  fireEvent.keyDown(host, { key: 'Tab', ctrlKey: true })
  await waitFor(() => expect(screen.getByRole('tab', { name: '资产' })).toHaveAttribute('aria-selected', 'true'))
  expect(document.querySelector('.app-shell')).not.toHaveClass('terminal-fullscreen')
  expect(remote).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true })
  await screen.findByLabelText('production-web SSH 终端')
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  expect(backend.closeSSHSession).not.toHaveBeenCalled()
  expect(backend.writeSSHSession).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = await screen.findByRole('dialog', { name: '快速连接' })
  fireEvent.keyDown(dialog, { key: 'Tab', ctrlKey: true })
  expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('production-web')
  expect(dialog).toBeVisible()
})

test('Tab 激活控件使用标准 tab 语义和 roving tabindex', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const assetsTab = await screen.findByRole('tab', { name: '资产' })
  expect(assetsTab.tagName).toBe('BUTTON')
  expect(assetsTab).toHaveAttribute('tabindex', '0')
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))

  expect(screen.getByRole('tab', { name: '资产' })).toHaveAttribute('tabindex', '-1')
  expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('tabindex', '0')
})

test('仅在相邻的未选中 Tab 之间显示分隔线', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      workspace: {
        activeTabId: 'system:assets',
        tabs: [
          { id: 'system:assets', type: 'assets' },
          { id: 'system:profiles', type: 'profiles' },
          { id: 'system:settings', type: 'settings' },
        ],
      },
    }),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const tablist = await screen.findByRole('tablist', { name: '工作区 Tab' })
  expect(tablist.querySelectorAll('.tab-separator')).toHaveLength(1)
  expect(tablist.querySelector('.tab-separator')?.parentElement).toContainElement(screen.getByRole('tab', { name: 'Profile' }))

  await user.click(screen.getByRole('tab', { name: '设置' }))
  expect(tablist.querySelectorAll('.tab-separator')).toHaveLength(1)
  expect(tablist.querySelector('.tab-separator')?.parentElement).toContainElement(screen.getByRole('tab', { name: '资产' }))
})

test('鼠标中键关闭 Tab，右键不会误关闭', async () => {
  const backend = makeBackend()
  render(<App backend={backend} />)

  const assetsTab = await screen.findByRole('tab', { name: '资产' })
  fireEvent(assetsTab, new MouseEvent('auxclick', { bubbles: true, button: 2 }))
  expect(screen.getByRole('tab', { name: '资产' })).toBeInTheDocument()

  fireEvent(assetsTab, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
  expect(await screen.findByRole('heading', { name: '开始使用 JumpAccess' })).toBeInTheDocument()
  expect(screen.queryByRole('tab', { name: '资产' })).not.toBeInTheDocument()
})

test('鼠标拖拽 Tab 会调整顺序并保存工作区', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('tab', { name: '资产' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await waitFor(() => expect(backend.saveWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({
    tabs: [
      expect.objectContaining({ type: 'assets' }),
      expect.objectContaining({ type: 'profiles' }),
      expect.objectContaining({ type: 'settings' }),
    ],
  })))

  const values: Record<string, string> = {}
  const dataTransfer = {
    dropEffect: 'none',
    effectAllowed: 'none',
    getData: (type: string) => values[type] ?? '',
    setData: (type: string, value: string) => { values[type] = value },
  }
  const assetsTab = screen.getByRole('tab', { name: '资产' })
  const settingsTab = screen.getByRole('tab', { name: '设置' })
  fireEvent.dragStart(assetsTab, { dataTransfer })
  fireEvent.dragOver(settingsTab, { dataTransfer })
  fireEvent.drop(settingsTab, { dataTransfer })

  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Profile', '设置', '资产'])
  await waitFor(() => expect(backend.saveWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({
    tabs: [
      expect.objectContaining({ type: 'profiles' }),
      expect.objectContaining({ type: 'settings' }),
      expect.objectContaining({ type: 'assets' }),
    ],
  })))
})

test('Windows 关闭按钮等待工作区保存完成后再退出', async () => {
  let resolveSave: () => void = () => undefined
  const saveWorkspace = vi.fn().mockReturnValue(new Promise<void>((resolve) => { resolveSave = resolve }))
  const backend = makeBackend({ saveWorkspace })
  const quit = vi.fn()
  const previousRuntime = window.runtime
  window.runtime = {
    EventsOnMultiple: vi.fn().mockReturnValue(() => undefined),
    Quit: quit,
  }
  const user = userEvent.setup()

  try {
    render(<App backend={backend} />)
    await screen.findByRole('heading', { name: '资产' })
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: '关闭窗口' }))

    expect(quit).not.toHaveBeenCalled()
    resolveSave()
    await waitFor(() => expect(quit).toHaveBeenCalledTimes(1))
  } finally {
    window.runtime = previousRuntime
  }
})

test('Windows 最小化交给后端记录当前显示器，恢复焦点时校正窗口可见性', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '最小化' }))
  expect(backend.minimizeWindow).toHaveBeenCalledTimes(1)

  fireEvent.focus(window)
  expect(backend.ensureWindowVisible).toHaveBeenCalledTimes(1)
})

test('Windows 最大化按钮随窗口状态切换最大化和还原图标', async () => {
  let maximized = false
  const previousRuntime = window.runtime
  const flags = { enableResize: true, resizeEdge: 'n-resize', defaultCursor: '' }
  Object.defineProperty(window, 'wails', { configurable: true, value: { flags } })
  document.documentElement.style.cursor = 'n-resize'
  window.runtime = {
    EventsOnMultiple: vi.fn().mockReturnValue(() => undefined),
    WindowIsMaximised: vi.fn().mockImplementation(async () => maximized),
    WindowToggleMaximise: vi.fn().mockImplementation(() => { maximized = !maximized }),
  }
  const user = userEvent.setup()

  try {
    render(<App backend={makeBackend()} />)
    await screen.findByRole('heading', { name: '资产' })

    const maximize = await screen.findByRole('button', { name: '最大化窗口' })
    expect(maximize.querySelector('.lucide-square')).toBeInTheDocument()

    await user.click(maximize)

    const restore = await screen.findByRole('button', { name: '还原窗口' })
    expect(restore.querySelector('.lucide-copy')).toBeInTheDocument()
    expect(flags.enableResize).toBe(false)
    expect(flags.resizeEdge).toBeUndefined()
    expect(document.documentElement.style.cursor).toBe('')

    maximized = false
    fireEvent.resize(window)
    expect(await screen.findByRole('button', { name: '最大化窗口' })).toBeInTheDocument()
    expect(flags.enableResize).toBe(true)

    maximized = true
    fireEvent.resize(window)
    expect(await screen.findByRole('button', { name: '还原窗口' })).toBeInTheDocument()
    expect(flags.enableResize).toBe(false)
  } finally {
    window.runtime = previousRuntime
    Reflect.deleteProperty(window, 'wails')
    document.documentElement.style.cursor = ''
  }
})

test('启动时已最大化的 Windows 窗口关闭边缘缩放', async () => {
  const previousRuntime = window.runtime
  const flags = { enableResize: true, resizeEdge: 's-resize', defaultCursor: 'default' }
  Object.defineProperty(window, 'wails', { configurable: true, value: { flags } })
  document.documentElement.style.cursor = 's-resize'
  window.runtime = {
    EventsOnMultiple: vi.fn().mockReturnValue(() => undefined),
    WindowIsMaximised: vi.fn().mockResolvedValue(true),
  }
  try {
    render(<App backend={makeBackend()} />)
    await screen.findByRole('button', { name: '还原窗口' })
    expect(flags.enableResize).toBe(false)
    expect(flags.resizeEdge).toBeUndefined()
    expect(document.documentElement.style.cursor).toBe('default')
  } finally {
    window.runtime = previousRuntime
    Reflect.deleteProperty(window, 'wails')
    document.documentElement.style.cursor = ''
  }
})

test('恢复 SSH Tab 时保持断连并且不自动连接', async () => {
  terminalKeyHandlers.length = 0
  terminalWrites.length = 0
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      workspace: {
        activeTabId: 'ssh-restored',
        tabs: [{
          id: 'ssh-restored', type: 'ssh', profile: 'production', organization: 'org-1',
          target: 'production-web', account: 'account-1', alias: 'production-web',
          assetId: 'asset-1', assetName: 'prod-web-01',
        }],
      },
    }),
  })

  render(<App backend={backend} />)

  const restored = await screen.findByRole('tab', { name: /production-web/ })
  expect(restored).toHaveTextContent('production-webprod-web-01')
  expect(restored).toHaveAttribute('title', expect.stringContaining('ID: asset-1'))
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await waitFor(() => expect(terminalWrites.join('')).toContain('Connection closed.\r\n\r\nPress Enter to reconnect ...'))
})

test.each([
  { theme: 'light', terminalColorScheme: 'nord', background: '#2e3440' },
  { theme: 'dark', terminalColorScheme: 'catppuccin-latte', background: '#eff1f5' },
] as const)('应用 $theme 主题下终端内容与四周留白统一使用 $terminalColorScheme 背景', async ({ theme, terminalColorScheme, background }) => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      preferences: { ...bootstrapState.preferences, theme, terminalColorScheme },
      workspace: {
        activeTabId: 'ssh-restored',
        tabs: [{
          id: 'ssh-restored', type: 'ssh', profile: 'production', organization: 'org-1',
          target: 'production-web', account: 'account-1', alias: 'production-web',
          assetId: 'asset-1', assetName: 'prod-web-01',
        }],
      },
    }),
  })
  const { container } = render(<><style>{appStyles}</style><App backend={backend} /></>)
  await screen.findByRole('tab', { name: /production-web/ })
  const terminalHost = await screen.findByLabelText('production-web SSH 终端')
  expect(container.querySelector('.terminal-screen')).toHaveStyle({ backgroundColor: background })
  expect(container.querySelector('.terminal-screen')).toHaveStyle({ padding: '12px' })
  expect(terminalHost).toHaveStyle({ backgroundColor: background })
  expect(container.querySelector('.terminal-toolbar')).not.toHaveStyle({ backgroundColor: background })
})

test('断连 SSH Tab 连按 Enter 只启动一次重连', async () => {
  terminalKeyHandlers.length = 0
  let resolveStart: (session: SessionState) => void = () => undefined
  const start = new Promise<SessionState>((resolve) => { resolveStart = resolve })
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      workspace: {
        activeTabId: 'ssh-restored',
        tabs: [{
          id: 'ssh-restored', type: 'ssh', profile: 'production', organization: 'org-1',
          target: 'production-web', account: 'account-1', alias: 'production-web',
          assetId: 'asset-1', assetName: 'prod-web-01',
        }],
      },
    }),
    startSSHSession: vi.fn().mockReturnValue(start),
  })
  render(<App backend={backend} />)
  await screen.findByRole('tab', { name: /production-web/ })
  await waitFor(() => expect(terminalKeyHandlers.length).toBeGreaterThan(0))
  const enter = {
    type: 'keydown', key: 'Enter', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent

  act(() => {
    terminalKeyHandlers.at(-1)?.(enter)
    terminalKeyHandlers.at(-1)?.(enter)
  })

  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledTimes(1))
  resolveStart({
    id: 'reconnected-1', status: 'connecting', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  })
})

test('连接结果返回前关闭 Tab 会回收后续创建的 Session', async () => {
  let resolveStart: (session: SessionState) => void = () => undefined
  const start = new Promise<SessionState>((resolve) => { resolveStart = resolve })
  const backend = makeBackend({ startSSHSession: vi.fn().mockReturnValue(start) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await user.click(await screen.findByRole('button', { name: '关闭 production-web Tab' }))
  expect(await screen.findByRole('dialog', { name: '关闭 SSH Tab' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '关闭 Tab' }))

  await act(async () => resolveStart({
    id: 'late-session', status: 'connecting', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }))

  await waitFor(() => expect(backend.closeSSHSession).toHaveBeenCalledWith('late-session'))
  expect(screen.queryByRole('tab', { name: /production-web/ })).not.toBeInTheDocument()
})

test('顶部单例页不重复打开，且允许关闭最后一个 Tab', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })

  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  await user.click(screen.getByRole('button', { name: '关闭 Profile Tab' }))
  await user.click(screen.getByRole('button', { name: '关闭 资产 Tab' }))

  expect(await screen.findByRole('heading', { name: '开始使用 JumpAccess' })).toBeInTheDocument()
  await waitFor(() => expect(backend.saveWorkspace).toHaveBeenLastCalledWith({ activeTabId: '', tabs: [] }))
})

test('macOS 保留原生 traffic lights，Profile 状态图标右侧不渲染自定义窗口按钮', async () => {
  const platform = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
  render(<App backend={makeBackend()} />)

  await screen.findByRole('heading', { name: '资产' })
  expect(screen.queryByLabelText('窗口控制')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '打开 Profile，认证状态：production，已认证' })).toBeInTheDocument()
  platform.mockRestore()
})

test('加载分页资产，搜索 Alias，并支持立即同步', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  expect(await screen.findByRole('heading', { name: '资产' })).toBeInTheDocument()
  await waitFor(() => expect(backend.listAssets).toHaveBeenCalledWith({
    profile: 'production', organization: 'org-1', search: '', offset: 0, limit: 100,
  }))
  const search = screen.getByRole('searchbox', { name: '搜索资产或 Alias' })
  await user.type(search, 'production-web')
  await waitFor(() => expect(backend.listAssets).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'production-web', offset: 0 })))

  const callsBeforeRefresh = vi.mocked(backend.listAssets).mock.calls.length
  expect(screen.queryByText('production 资产同步成功')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '立即同步' }))
  await waitFor(() => expect(vi.mocked(backend.listAssets).mock.calls.length).toBeGreaterThan(callsBeforeRefresh))
  expect(screen.getByText(/最近同步/)).toBeInTheDocument()
  expect(backend.listOrganizations).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('production 资产同步成功')).toBeInTheDocument()
})

test.each([
  { name: '当天', synced: [2026, 9, 8], today: [2026, 9, 8], expected: '11:19:28' },
  { name: '跨日', synced: [2026, 9, 7], today: [2026, 9, 8], expected: '2026/10/07 11:19:28' },
  { name: '跨月同日', synced: [2026, 8, 8], today: [2026, 9, 8], expected: '2026/09/08 11:19:28' },
  { name: '跨年同月同日', synced: [2025, 9, 8], today: [2026, 9, 8], expected: '2025/10/08 11:19:28' },
])('最近同步按本地日期显示时间：$name', async ({ synced, today, expected }) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date(synced[0], synced[1], synced[2], 11, 19, 28))
    const backend = makeBackend()
    const { rerender } = render(<App backend={backend} />)
    expect(await screen.findByText('最近同步 11:19:28')).toBeInTheDocument()

    vi.setSystemTime(new Date(today[0], today[1], today[2], 12))
    rerender(<App backend={backend} />)
    expect(screen.getByText(`最近同步 ${expected}`)).toBeInTheDocument()
    expect(backend.listAssets).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})

test('自动同步在其他 Tab 满 24 小时重读已浏览的页，翻页不推迟同步', async () => {
  const hour = 60 * 60 * 1000
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const listAssets = vi.fn<Backend['listAssets']>(async ({ offset }) => ({
      ...assetPage, count: 101, offset, results: [{ ...assetPage.results[0], id: `asset-${offset}` }],
    }))
    const backend = makeBackend({ listAssets })
    await act(async () => { render(<App backend={backend} />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(23 * hour) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一页' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开设置' })) })
    expect(listAssets.mock.calls.map(([request]) => request.offset)).toEqual([0, 100])

    await act(async () => { await vi.advanceTimersByTimeAsync(hour) })
    expect(listAssets.mock.calls.map(([request]) => request.offset)).toEqual([0, 100, 0, 100])
    expect(screen.queryByText('production 资产同步成功')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '资产' }))
    expect(screen.getByText('101–101 / 101')).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('手动同步成功重新计时，休眠多日只补一次，自动同步失败五分钟后重试', async () => {
  const hour = 60 * 60 * 1000
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const listAssets = vi.fn<Backend['listAssets']>().mockResolvedValue(assetPage)
    const backend = makeBackend({ listAssets })
    const app = render(<App backend={backend} />)
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(23 * hour) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '立即同步' })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(hour) })
    expect(listAssets).toHaveBeenCalledTimes(2)
    const priorSync = screen.getByText(/最近同步/).textContent
    let fail!: (error: Error) => void
    listAssets.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    vi.setSystemTime(Date.now() + 72 * hour)
    await act(async () => {
      fireEvent.focus(window)
      fireEvent(window, new Event('online'))
    })
    expect(listAssets).toHaveBeenCalledTimes(3)
    await act(async () => { fail(new Error('自动同步失败')) })
    expect(screen.getByText(/最近同步/).textContent?.slice(-8)).toEqual(priorSync?.slice(-8))
    expect(screen.getByTestId('asset-row-asset-1')).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1) })
    expect(listAssets).toHaveBeenCalledTimes(3)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(listAssets).toHaveBeenCalledTimes(4)
    app.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(24 * hour) })
    expect(listAssets).toHaveBeenCalledTimes(4)
  } finally {
    vi.useRealTimers()
  }
})

test('首次资产加载完成前显示尚未同步', async () => {
  const backend = makeBackend({ listAssets: vi.fn().mockReturnValue(new Promise<AssetPage>(() => {})) })
  render(<App backend={backend} />)
  expect(await screen.findByText('最近同步 尚未同步')).toBeInTheDocument()
})

test('资产列表每页 100 条，前后翻页使用对应偏移量', async () => {
  const results = Array.from({ length: 101 }, (_, index) => ({
    ...assetPage.results[0], id: `asset-${index + 1}`, name: `分页资产-${index + 1}`, aliases: [],
  }))
  const backend = makeBackend({
    listAssets: vi.fn().mockImplementation(async (request) => ({
      ...assetPage, count: results.length, offset: request.offset, limit: request.limit,
      results: results.slice(request.offset, request.offset + request.limit),
    })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  expect(await screen.findByText('1–100 / 101')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: '下一页' }))
  expect(await screen.findByText('101–101 / 101')).toBeInTheDocument()
  expect(backend.listAssets).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 100, limit: 100 }))
  expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled()

  await user.click(screen.getByRole('button', { name: '上一页' }))
  expect(await screen.findByText('1–100 / 101')).toBeInTheDocument()
  expect(backend.listAssets).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, limit: 100 }))
})

test('同步重读已浏览页并批量核对缺失资产，失败保留旧页面和快速连接缓存', async () => {
  const asset = (id: string) => ({ ...assetPage.results[0], id, name: id, aliases: [] })
  let changed = false
  const backend = makeBackend({
    listAssets: vi.fn(async ({ offset }) => {
      const names = changed ? ['new-one', 'old-one', 'new-three'] : ['old-one', 'moved-away', 'deleted']
      return { ...assetPage, offset, count: 201, results: [asset(names[offset / 100])] }
    }),
    getAsset: vi.fn(async ({ asset: id }) => ({ ...assetDetail, ...asset(id) })),
    listAssetsByIDs: vi.fn().mockRejectedValueOnce(new Error('批量核对失败')).mockResolvedValue([asset('moved-away')]),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  for (const name of ['old-one', 'moved-away']) {
    await screen.findByTestId('asset-row-' + name)
    await user.click(screen.getByRole('button', { name: '下一页' }))
  }
  await screen.findByTestId('asset-row-deleted')
  changed = true
  await user.click(screen.getByRole('button', { name: '立即同步' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('批量核对失败')
  expect(screen.getByTestId('asset-row-deleted')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '立即同步' }))
  await screen.findByTestId('asset-row-new-three')
  expect(vi.mocked(backend.listAssets).mock.calls.slice(-3).map(([r]) => r.offset).sort((a,b) => a-b)).toEqual([0,100,200])
  expect(backend.listAssetsByIDs).toHaveBeenLastCalledWith('production', 'org-1', ['moved-away', 'deleted'])
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
  expect(dialog.getByText('moved-away')).toBeInTheDocument()
  expect(dialog.queryByText('deleted')).not.toBeInTheDocument()
})

test('同步按原搜索词重读分页，当前页消失时显示最后有效页且不重复请求', async () => {
  let count = 201
  const backend = makeBackend({
    listAssets: vi.fn(async r => ({
      ...assetPage, offset: r.offset, count: r.search ? count : 1,
      results: r.offset < count ? assetPage.results : [],
    })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.type(screen.getByRole('searchbox', { name: '搜索资产或 Alias' }), 'web')
  for (const position of ['1–1 / 201', '101–101 / 201']) {
    await screen.findByText(position)
    await user.click(screen.getByRole('button', { name: '下一页' }))
  }
  await screen.findByText('201–201 / 201')
  count = 120
  vi.mocked(backend.listAssets).mockClear()
  await user.click(screen.getByRole('button', { name: '立即同步' }))
  await screen.findByText('101–101 / 120')
  expect(vi.mocked(backend.listAssets).mock.calls.map(([r]) => [r.search, r.offset])).toEqual([['', 0], ['web', 0], ['web', 100], ['web', 200]])
  expect(backend.listAssetsByIDs).not.toHaveBeenCalled()
})

test.each(['加载失败', '返回空列表', '未选择组织'])('立即同步在组织列表%s后重试并填充选项', async (scenario) => {
  const listOrganizations = vi.fn().mockResolvedValue([{ id: 'org-1', name: '研发中心' }])
  if (scenario === '返回空列表') listOrganizations.mockResolvedValueOnce([])
  else listOrganizations.mockRejectedValueOnce(new Error('组织网络不可用'))
  const backend = makeBackend({
    listOrganizations,
    ...(scenario === '未选择组织' ? {
      bootstrap: vi.fn().mockResolvedValue({
        ...bootstrapState,
        currentOrganization: '',
        profiles: bootstrapState.profiles.map((item) => ({ ...item, organization: '' })),
      }),
    } : {}),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  if (scenario !== '返回空列表') {
    expect(await screen.findByRole('alert')).toHaveTextContent('组织网络不可用')
    await user.click(screen.getByRole('button', { name: '关闭错误提示' }))
  }
  const sync = await screen.findByRole('button', { name: '立即同步' })
  expect(sync).toBeEnabled()
  const assetCalls = vi.mocked(backend.listAssets).mock.calls.length
  await user.click(sync)

  await waitFor(() => expect(listOrganizations).toHaveBeenCalledTimes(2))
  expect(listOrganizations).toHaveBeenLastCalledWith('production')
  await user.click(screen.getByRole('button', { name: /^当前 Organization：/ }))
  expect(await screen.findByRole('option', { name: /^研发中心/ })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  if (scenario === '未选择组织') expect(backend.listAssets).not.toHaveBeenCalled()
  else expect(vi.mocked(backend.listAssets).mock.calls.length).toBeGreaterThan(assetCalls)
})

test('组织重试期间保持同步中，失败后可以再次同步', async () => {
  let rejectRetry!: (reason: Error) => void
  const listOrganizations = vi.fn()
    .mockRejectedValueOnce(new Error('组织网络不可用'))
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRetry = reject }))
    .mockResolvedValue([{ id: 'org-1', name: '研发中心' }])
  const backend = makeBackend({ listOrganizations })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('alert')
  await user.click(screen.getByRole('button', { name: '关闭错误提示' }))
  await user.click(await screen.findByRole('button', { name: '立即同步' }))
  await waitFor(() => expect(listOrganizations).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(backend.listAssets).toHaveBeenCalledTimes(2))
  expect(screen.getByRole('button', { name: '同步中…' })).toBeDisabled()
  expect(screen.queryByText('production 资产同步成功')).not.toBeInTheDocument()
  await act(async () => rejectRetry(new Error('组织重试失败')))
  expect(await screen.findByRole('alert')).toHaveTextContent('组织重试失败')
  expect(screen.queryByText('production 资产同步成功')).not.toBeInTheDocument()
  await user.click(await screen.findByRole('button', { name: '立即同步' }))

  expect(await screen.findByRole('button', { name: '当前 Organization：研发中心' })).toBeInTheDocument()
  expect(listOrganizations).toHaveBeenCalledTimes(3)
})

test.each([true, false])('未选择组织时同步结果给出明确提示，已有组织：%s', async (hasOrganizations) => {
  const state = { ...bootstrapState, currentOrganization: '', profiles: bootstrapState.profiles.map(item => ({ ...item, organization: '' })) }
  const backend = makeBackend({ bootstrap: vi.fn().mockResolvedValue(state), listOrganizations: vi.fn().mockResolvedValue(hasOrganizations ? [{ id: 'org-1', name: '研发中心' }] : []) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled())
  await user.click(screen.getByRole('button', { name: '立即同步' }))
  expect(await screen.findByRole('status')).toHaveTextContent(hasOrganizations ? '请先选择 Organization，再同步资产。' : '没有可用的 Organization')
  expect(backend.listAssets).not.toHaveBeenCalled()
})

test('手动同步等待认证状态加载，失败不提示成功', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled())
  vi.mocked(backend.getAuthStatus).mockRejectedValueOnce(new Error('认证状态读取失败'))
  await user.click(screen.getByRole('button', { name: '立即同步' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('认证状态读取失败')
  expect(screen.queryByText('production 资产同步成功')).not.toBeInTheDocument()
})

test('复制在剪贴板写入成功后提示，失败不会报告成功', async () => {
  const user = userEvent.setup()
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'))
  render(<App backend={makeBackend()} />)
  await user.click(await screen.findByRole('button', { name: '复制 Asset ID' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('复制失败')
  expect(screen.queryByText('已复制到剪贴板')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '关闭错误提示' }))
  write.mockResolvedValueOnce(undefined)
  await user.click(screen.getByRole('button', { name: '复制 Asset ID' }))
  expect(await screen.findByRole('status')).toHaveTextContent('已复制到剪贴板')
  expect(write).toHaveBeenLastCalledWith('asset-1')
  write.mockRestore()
})

test('切换 Profile 后忽略原 Profile 尚未完成的同步结果', async () => {
  let finish!: (page: AssetPage) => void
  const state = { ...bootstrapState, profiles: [...bootstrapState.profiles, { ...bootstrapState.profiles[0], name: 'staging' }] }
  const backend = makeBackend({ bootstrap: vi.fn().mockResolvedValue(state) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled())
  vi.mocked(backend.listAssets).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await user.click(screen.getByRole('button', { name: '立即同步' }))
  await user.click(screen.getByRole('button', { name: '当前 Profile：production' }))
  await user.click(screen.getByRole('option', { name: /staging/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: '当前 Profile：staging' })).toBeInTheDocument())
  await act(async () => finish(assetPage))
  expect(screen.queryByText('production 资产同步成功')).not.toBeInTheDocument()
  expect(screen.queryByText('staging 资产同步成功')).not.toBeInTheDocument()
})

test('资产列表仅在类型列显示产品图标，名称列保留资产名称和地址', async () => {
  const asset = { ...assetPage.results[0], type: '视窗主机', typeValue: 'windows', category: '主机', categoryValue: 'host' }
  const backend = makeBackend({ listAssets: vi.fn().mockResolvedValue({ ...assetPage, results: [asset] }) })
  render(<App backend={backend} />)
  const row = within(await screen.findByTestId('asset-row-asset-1'))
  const identity = row.getAllByRole('cell')[0]
  expect(identity).toHaveTextContent(asset.name)
  expect(identity).toHaveTextContent(asset.address)
  expect(identity.querySelector('img, [role="img"]')).toBeNull()
  const cell = row.getByRole('cell', { name: '视窗主机' })
  expect(cell.querySelector('img')).toHaveAttribute('aria-hidden', 'true')
  expect(cell.querySelector('img')).toHaveAttribute('data-product', 'windows')
})

test.each([
  { type: 'MySQL', category: 'Database', protocols: [{ name: 'mysql', port: 3306 }], message: 'JumpAccess 暂不支持 MYSQL 协议。', ssh: false },
  { type: 'Windows', category: 'Host', protocols: [{ name: 'rdp', port: 3389 }, { name: 'SSH', port: 22 }], message: 'JumpAccess 暂不支持 RDP 协议。', ssh: true },
  { type: 'Linux', category: 'Host', protocols: [], message: '当前没有可用的授权协议。', ssh: false },
])('资产详情展示 $type 的授权协议及能力边界', async ({ type, category, protocols, message, ssh }) => {
  const asset = { ...assetPage.results[0], type, category }
  const backend = makeBackend({
    listAssets: vi.fn().mockResolvedValue({ ...assetPage, results: [asset] }),
    getAsset: vi.fn().mockResolvedValue({ ...assetDetail, ...asset, protocols }),
  })
  render(<App backend={backend} />)
  const pane = within(await screen.findByRole('complementary', { name: '资产详情' }))
  expect(await pane.findByText(message)).toBeInTheDocument()
  expect(pane.getByRole('img', { name: `${type} 资产` })).toHaveAttribute('data-product', type.toLowerCase())
  for (const protocol of protocols) expect(pane.getByText(`${protocol.name.toUpperCase()} : ${protocol.port}`)).toBeInTheDocument()
  expect(!!pane.queryByRole('button', { name: `连接 ${asset.name}` })).toBe(ssh)
  expect(pane.queryByRole('button', { name: `使用 SFTP 连接 ${asset.name}` })).not.toBeInTheDocument()
  expect(backend.startSSHSession).not.toHaveBeenCalled()
})

test('资产详情区分加载失败与无授权协议，并可重试', async () => {
  const backend = makeBackend({ getAsset: vi.fn().mockRejectedValueOnce(new Error('连接中断')).mockResolvedValue(assetDetail) })
  render(<App backend={backend} />)
  const pane = within(await screen.findByRole('complementary', { name: '资产详情' }))
  expect(await pane.findByText('资产详情加载失败')).toBeInTheDocument()
  expect(pane.queryByText('当前没有可用的授权协议。')).not.toBeInTheDocument()
  await userEvent.click(pane.getByRole('button', { name: '重新加载资产详情' }))
  expect(await pane.findByText('SSH : 22')).toBeInTheDocument()
  expect(pane.queryByText('资产详情加载失败')).not.toBeInTheDocument()
})

test('详情管理全部 Alias，与列表同步新增、编辑、账号绑定和确认删除', async () => {
  const created = { ...assetPage.results[0].aliases[0], name: 'detail-new' }
  const backend = makeBackend({
    createAlias: vi.fn().mockResolvedValue(created),
    renameAlias: vi.fn().mockResolvedValue({ ...created, name: 'detail-renamed' }),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  const row = within(await screen.findByTestId('asset-row-asset-1'))
  const pane = within(screen.getByRole('complementary', { name: '资产详情' }))
  expect(pane.getByText('production-web')).toBeInTheDocument()
  expect(pane.getByText('web-any')).toBeInTheDocument()
  await user.click(pane.getByRole('button', { name: '添加 Alias' }))
  let dialog = within(await screen.findByRole('dialog', { name: '创建 Alias' }))
  await user.type(dialog.getByLabelText('Alias 名称'), 'detail-new')
  await user.click(dialog.getByRole('button', { name: '保存 Alias' }))
  expect(await pane.findByText('detail-new')).toBeInTheDocument()
  expect(row.getByText('detail-new')).toBeInTheDocument()
  await user.click(pane.getByRole('button', { name: '详情：编辑 detail-new' }))
  dialog = within(await screen.findByRole('dialog', { name: '编辑 Alias' }))
  await user.clear(dialog.getByLabelText('Alias 名称'))
  await user.type(dialog.getByLabelText('Alias 名称'), 'detail-renamed')
  await user.click(dialog.getByRole('button', { name: '保存 Alias' }))
  expect(await row.findByText('detail-renamed')).toBeInTheDocument()
  expect(pane.queryByText('detail-new')).not.toBeInTheDocument()
  await user.selectOptions(pane.getByLabelText('详情：detail-renamed 默认账号'), 'account-2')
  await waitFor(() => expect(row.getByLabelText('detail-renamed 默认账号')).toHaveDisplayValue('ops'))
  await user.click(pane.getByRole('button', { name: '详情：删除 detail-renamed' }))
  dialog = within(await screen.findByRole('dialog', { name: '删除 Alias' }))
  await user.click(dialog.getByRole('button', { name: '取消' }))
  expect(backend.deleteAlias).not.toHaveBeenCalled()
  expect(pane.getByText('detail-renamed')).toBeInTheDocument()
  await user.click(pane.getByRole('button', { name: '详情：删除 detail-renamed' }))
  dialog = within(await screen.findByRole('dialog', { name: '删除 Alias' }))
  await user.click(dialog.getByRole('button', { name: '确认删除 detail-renamed' }))
  await waitFor(() => expect(pane.queryByText('detail-renamed')).not.toBeInTheDocument())
  expect(row.queryByText('detail-renamed')).not.toBeInTheDocument()
  expect(row.getByText('production-web')).toBeInTheDocument()
  expect(pane.getByText('production-web')).toBeInTheDocument()
})

test('资产详情不显示 Gateway 主机密钥提示', async () => {
  render(<App backend={makeBackend()} />)

  await screen.findByRole('heading', { name: '资产' })
  await screen.findByRole('heading', { name: 'prod-web-01' })
  expect(screen.queryByText('严格校验 Gateway 主机密钥')).not.toBeInTheDocument()
})

test('资产详情中的 Asset ID 右对齐并保留可收缩文本和复制按钮', async () => {
  render(<><style>{appStyles}</style><App backend={makeBackend()} /></>)

  const copyButton = await screen.findByRole('button', { name: '复制 Asset ID' })
  const value = copyButton.parentElement?.querySelector('.asset-id-text')

  expect(value).toHaveTextContent('asset-1')
  expect(value).toHaveAttribute('title', 'asset-1')
  expect(getComputedStyle(value!)).toHaveProperty('textAlign', 'right')
  expect(getComputedStyle(copyButton.parentElement!)).toHaveProperty('justifyContent', 'flex-end')
})

test('在资产行内纵向展示全部 Alias，并分别绑定账号和连接', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const row = await screen.findByTestId('asset-row-asset-1')
  expect(within(row).getByText('production-web')).toBeInTheDocument()
  expect(within(row).getByText('web-any')).toBeInTheDocument()
  expect(within(row).queryByRole('button', { name: '创建 Alias' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '为资产创建 Alias' })).not.toBeInTheDocument()

  const accountSelect = within(row).getByLabelText('production-web 默认账号')
  await waitFor(() => expect(accountSelect).toHaveDisplayValue('deploy'))
  await user.selectOptions(accountSelect, 'account-2')
  await waitFor(() => expect(backend.setAliasAccount).toHaveBeenCalledWith({
    profile: 'production', name: 'production-web', account: 'account-2',
  }))

  await user.click(within(row).getByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({
    profile: 'production', organization: 'org-1', target: 'production-web', account: 'account-2',
  })))
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const quick = within(await screen.findByRole('dialog', { name: '快速连接' }))
  expect(quick.getByText('production-web').closest('[role="row"]')).toHaveTextContent('（ops）')
})

test('已有 Alias 的资产仍可从更多操作菜单继续创建', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const row = await screen.findByTestId('asset-row-asset-1')
  await user.click(within(row).getByRole('button', { name: 'prod-web-01 更多操作' }))
  const menu = screen.getByRole('menu')
  await user.click(within(menu).getByRole('menuitem', { name: '创建 Alias' }))

  expect(await screen.findByRole('dialog', { name: '创建 Alias' })).toBeInTheDocument()
})

test('删除 Alias 使用应用内确认对话框', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  const systemConfirm = vi.spyOn(window, 'confirm').mockReturnValue(true)

  try {
    render(<App backend={backend} />)
    const row = await screen.findByTestId('asset-row-asset-1')

    await user.click(within(row).getByRole('button', { name: '删除 production-web' }))
    expect(systemConfirm).not.toHaveBeenCalled()
    let dialog = await screen.findByRole('dialog', { name: '删除 Alias' })
    expect(within(dialog).getByText('production-web')).toBeInTheDocument()
    expect(backend.deleteAlias).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '删除 Alias' })).not.toBeInTheDocument()

    await user.click(within(row).getByRole('button', { name: '删除 production-web' }))
    dialog = await screen.findByRole('dialog', { name: '删除 Alias' })
    await user.click(within(dialog).getByRole('button', { name: '确认删除 production-web' }))
    await waitFor(() => expect(backend.deleteAlias).toHaveBeenCalledWith('production', 'production-web'))
    expect(within(row).queryByText('production-web')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '新建连接' }))
    const quick = within(await screen.findByRole('dialog', { name: '快速连接' }))
    expect(quick.queryByText('production-web')).not.toBeInTheDocument()
    expect(quick.getByText('web-any')).toBeInTheDocument()
  } finally {
    systemConfirm.mockRestore()
  }
})

test.each(['资产搜索', '创建 Alias', '编辑 Alias', '快速连接'])('%s 禁用自动文本更正并保留手动大小写输入', async (target) => {
  const user = userEvent.setup()
  render(<App backend={makeBackend()} />)
  const row = await screen.findByTestId('asset-row-asset-1')
  let input: HTMLElement
  if (target === '资产搜索') {
    input = screen.getByRole('searchbox', { name: '搜索资产或 Alias' })
  } else if (target === '快速连接') {
    await user.keyboard('{Control>}k{/Control}')
    input = await screen.findByRole('combobox', { name: '搜索资产或别名' })
  } else {
    if (target === '创建 Alias') {
      await user.click(within(screen.getByRole('complementary', { name: '资产详情' })).getByRole('button', { name: '添加 Alias' }))
    } else {
      await user.click(within(row).getByRole('button', { name: '编辑 production-web' }))
    }
    input = within(await screen.findByRole('dialog', { name: target })).getByLabelText('Alias 名称')
  }
  // DOM 测试验证字段约定；macOS 原生更正是否被抑制仍需实机验证。
  expect(input).toHaveAttribute('autocorrect', 'off')
  expect(input).toHaveAttribute('autocapitalize', 'none')
  expect(input).toHaveAttribute('spellcheck', 'false')
  await user.clear(input)
  await user.type(input, 'a Mixed-ID ')
  expect(input).toHaveValue('a Mixed-ID ')
})

test('编辑 Alias 名称时保留资产和默认账号', async () => {
  const renamedAlias = { ...assetPage.results[0].aliases[0], name: 'primary-web' }
  const backend = makeBackend({ renameAlias: vi.fn().mockResolvedValue(renamedAlias) })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const row = await screen.findByTestId('asset-row-asset-1')
  await user.click(within(row).getByRole('button', { name: '编辑 production-web' }))
  const dialog = await screen.findByRole('dialog', { name: '编辑 Alias' })
  const nameInput = within(dialog).getByLabelText('Alias 名称')
  expect(nameInput).toHaveValue('production-web')
  await user.clear(nameInput)
  await user.type(nameInput, 'primary-web')
  await user.click(within(dialog).getByRole('button', { name: '保存 Alias' }))

  await waitFor(() => expect(backend.renameAlias).toHaveBeenCalledWith({
    profile: 'production', currentName: 'production-web', newName: 'primary-web',
  }))
  expect(within(row).getByText('primary-web')).toBeInTheDocument()
  expect(within(row).getByLabelText('primary-web 默认账号')).toHaveDisplayValue('deploy')
  expect(within(row).getByText('web-any')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const quick = within(await screen.findByRole('dialog', { name: '快速连接' }))
  expect(quick.getByText('primary-web')).toBeInTheDocument()
  expect(quick.queryByText('production-web')).not.toBeInTheDocument()
})

test('点击资产行的 Alias 区域会打开详情，但操作控件不会切换资产', async () => {
  const secondAsset = { id: 'asset-2', name: 'new-server', address: '10.0.0.2', type: 'Linux', category: 'Host', aliases: [] }
  const secondDetail: AssetDetail = { ...secondAsset, accounts: assetDetail.accounts, protocols: assetDetail.protocols }
  const backend = makeBackend({
    listAssets: vi.fn().mockResolvedValue({ ...assetPage, count: 2, results: [...assetPage.results, secondAsset] }),
    getAsset: vi.fn(({ asset }) => Promise.resolve(asset === 'asset-2' ? secondDetail : assetDetail)),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const firstRow = await screen.findByTestId('asset-row-asset-1')
  const secondRow = await screen.findByTestId('asset-row-asset-2')
  await user.click(within(secondRow).getAllByRole('cell')[2])
  expect(await screen.findByRole('heading', { name: 'new-server' })).toBeInTheDocument()

  await user.click(within(firstRow).getByText('production-web'))
  expect(await screen.findByRole('heading', { name: 'prod-web-01' })).toBeInTheDocument()

  await user.click(within(secondRow).getAllByRole('cell')[2])
  await user.click(within(firstRow).getByRole('button', { name: 'prod-web-01 更多操作' }))
  expect(screen.getByRole('heading', { name: 'new-server' })).toBeInTheDocument()
})

test('从资产连接且存在多个账号时要求明确选择', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByTestId('asset-row-asset-1')
  await user.click(await screen.findByRole('button', { name: '连接 prod-web-01' }))
  expect(await screen.findByRole('dialog', { name: '选择连接账号' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /ops/ }))
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({
    target: 'asset-1', account: 'account-2',
  })))
})

test.each(['SSH', 'SFTP'] as const)('发起 %s 连接前刷新详情，用新的唯一账号连接并更新资产面板', async (protocol) => {
  const [oldAccount, newAccount] = assetDetail.accounts
  const detail = { ...assetDetail, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }
  const getAsset = vi.fn().mockResolvedValue({ ...detail, accounts: [oldAccount] })
  const backend = makeBackend({ getAsset })
  render(<App backend={backend} />)
  const pane = within(await screen.findByRole('complementary', { name: '资产详情' }))
  expect(await pane.findByText(oldAccount.username, { selector: 'strong' })).toBeVisible()
  getAsset.mockResolvedValue({ ...detail, accounts: [newAccount] })

  await userEvent.click(screen.getByRole('button', { name: `prod-web-01：连接 ${protocol}` }))
  const start = protocol === 'SSH' ? backend.startSSHSession : backend.startSFTPSession
  await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({ account: newAccount.id })))
  await userEvent.click(screen.getByRole('tab', { name: '资产' }))
  const updated = within(screen.getByRole('complementary', { name: '资产详情' }))
  expect(updated.getByText(newAccount.username, { selector: 'strong' })).toBeVisible()
  expect(updated.queryByText(oldAccount.username, { selector: 'strong' })).not.toBeInTheDocument()
})

test('未绑定账号的别名在连接前从唯一账号变成多个时用新列表询问', async () => {
  const getAsset = vi.fn().mockResolvedValue({ ...assetDetail, accounts: [assetDetail.accounts[0]] })
  const backend = makeBackend({ getAsset })
  render(<App backend={backend} />)
  const connect = await screen.findByRole('button', { name: '使用 web-any 连接' })
  getAsset.mockResolvedValue(assetDetail)
  await userEvent.click(connect)
  const dialog = within(await screen.findByRole('dialog', { name: '选择连接账号' }))
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await userEvent.click(dialog.getByRole('button', { name: /ops/ }))
  expect(backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({ target: 'web-any', account: 'account-2' }))
})

test('连接前刷新详情失败时报告原因，停止使用旧账号', async () => {
  const getAsset = vi.fn().mockResolvedValue({ ...assetDetail, accounts: [assetDetail.accounts[0]] })
  const backend = makeBackend({ getAsset })
  render(<App backend={backend} />)
  const connect = await screen.findByRole('button', { name: 'prod-web-01：连接 SSH' })
  getAsset.mockRejectedValue(new Error('无法读取最新授权'))
  await userEvent.click(connect)
  expect(await screen.findByText('无法读取最新授权')).toBeVisible()
  expect(backend.startSSHSession).not.toHaveBeenCalled()
})

test('设置主题会持久化 GUI 独有偏好，许可证位于关于栏', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const aboutSection = screen.getByRole('heading', { name: '关于 JumpAccess' }).closest('section')
  expect(aboutSection).not.toBeNull()
  expect(within(aboutSection!).getByRole('img', { name: 'JumpAccess 应用图标' })).toHaveAttribute(
    'src',
    expect.stringContaining('appicon.svg'),
  )
  await user.click(screen.getByRole('button', { name: '深色' }))
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ theme: 'dark' })))
  expect(document.documentElement).toHaveClass('dark')

  await user.click(screen.getByRole('button', { name: '查看许可证' }))
  expect(await screen.findByRole('dialog', { name: '开源许可证' })).toHaveTextContent('MIT License')
})

test.each(['dev', '0.2.0', '0.2.0-rc.1', '0.2.0-dev'])('设置只在开发版显示末尾的开发调试入口：%s', async (version) => {
  const backend = makeBackend({ bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, version }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: '打开设置' }))
  const navigation = screen.getByRole('navigation', { name: '设置导航' })
  if (version !== 'dev') {
    expect(within(navigation).queryByRole('button', { name: '开发调试' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '开发调试' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '演示普通消息' })).not.toBeInTheDocument()
    return
  }
  const entry = within(navigation).getByRole('button', { name: '开发调试' })
  expect(within(navigation).getAllByRole('button').at(-1)).toBe(entry)
  const section = screen.getByRole('heading', { name: '开发调试' }).closest('section')!
  expect(section.previousElementSibling).toHaveAttribute('id', 'settings-about')
  expect(section.nextElementSibling).toBeNull()
  expect(entry).toHaveAttribute('aria-controls', section.id)
  const scroll = screen.getByTestId('settings-scroll')
  Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 2000 }, clientHeight: { configurable: true, value: 500 }, scrollTop: { configurable: true, value: 1500 } })
  fireEvent.scroll(scroll)
  expect(entry).toHaveAttribute('aria-current', 'location')
  for (const label of ['演示普通消息', '演示警告', '演示错误']) await user.click(within(section).getByRole('button', { name: label }))
  expect(screen.getByText('这是一条普通消息，用于预览提示效果。').closest('[role="status"]')).toHaveClass('notification-info')
  expect(screen.getByText('这是一条警告，用于预览提示效果。').closest('[role="status"]')).toHaveClass('notification-warning')
  expect(screen.getByRole('alert')).toHaveTextContent('这是一条错误，用于预览提示效果。')
  expect(backend.refreshAuth).not.toHaveBeenCalled()
  expect(backend.savePreferences).not.toHaveBeenCalled()
})

test('设置页使用左侧导航和右侧单列滚动面板', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
  const scrollIntoView = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView,
  })

  try {
    render(<App backend={backend} />)

    await screen.findByRole('heading', { name: '资产' })
    await user.click(screen.getByRole('button', { name: '打开设置' }))

    const navigation = screen.getByRole('navigation', { name: '设置导航' })
    const navigationLabels = ['外观', '终端样式', '终端背景图', '终端行为', 'Tab 行为', '关于 JumpAccess']
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual(navigationLabels)
    expect(within(navigation).getByRole('button', { name: '外观' })).toHaveAttribute('aria-current', 'location')

    const scrollContainer = screen.getByTestId('settings-scroll')
    const sectionIDs = ['settings-appearance', 'settings-terminal-style', 'settings-terminal-background', 'settings-terminal-behavior', 'settings-tabs', 'settings-about']
    expect(Array.from(scrollContainer.querySelectorAll(':scope > .settings-stack > section')).map((section) => section.id)).toEqual(sectionIDs)

    await user.click(within(navigation).getByRole('button', { name: '终端行为' }))
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    expect(within(navigation).getByRole('button', { name: '终端行为' })).toHaveAttribute('aria-current', 'location')
  } finally {
    if (originalScrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
        configurable: true,
        value: originalScrollIntoView,
      })
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  }
})

test('切换 Tab 后保留资产列表和详情的滚动位置，关闭后重新打开从顶部开始', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const assetPane = (await screen.findByRole('heading', { name: '资产' })).closest('section')!
  const detailPane = (await screen.findByRole('heading', { name: 'prod-web-01' })).closest('aside')!
  assetPane.scrollTop = 640
  detailPane.scrollTop = 160
  fireEvent.scroll(assetPane)
  fireEvent.scroll(detailPane)
  const assetCalls = vi.mocked(backend.listAssets).mock.calls.length

  await user.click(screen.getByRole('button', { name: '打开设置' }))
  expect(screen.queryByRole('heading', { name: '资产' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('tab', { name: '资产' }))

  expect(screen.getByRole('heading', { name: '资产' }).closest('section')).toHaveProperty('scrollTop', 640)
  expect(screen.getByRole('heading', { name: 'prod-web-01' }).closest('aside')).toHaveProperty('scrollTop', 160)
  expect(backend.listAssets).toHaveBeenCalledTimes(assetCalls)
  await user.click(screen.getByRole('button', { name: '关闭 资产 Tab' }))
  expect(assetPane).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '打开资产' }))
  expect(screen.getByRole('heading', { name: '资产' }).closest('section')).toHaveProperty('scrollTop', 0)
})

test('设置页滚动时同步导航，切换 Tab 后保留视图，关闭后重新打开重置', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))

  const scrollContainer = screen.getByTestId('settings-scroll')
  const sectionOffsets: Record<string, number> = {
    'settings-appearance': 0,
    'settings-terminal-style': 220,
    'settings-terminal-background': 300,
    'settings-terminal-behavior': 380,
    'settings-tabs': 520,
    'settings-about': 760,
  }
  for (const [id, offsetTop] of Object.entries(sectionOffsets)) {
    Object.defineProperty(document.getElementById(id), 'offsetTop', { configurable: true, value: offsetTop })
  }
  scrollContainer.scrollTop = 500

  fireEvent.scroll(scrollContainer)

  const navigation = screen.getByRole('navigation', { name: '设置导航' })
  expect(within(navigation).getByRole('button', { name: 'Tab 行为' })).toHaveAttribute('aria-current', 'location')
  expect(within(navigation).getByRole('button', { name: '外观' })).not.toHaveAttribute('aria-current')

  await user.click(screen.getByRole('tab', { name: '资产' }))
  expect(screen.queryByRole('navigation', { name: '设置导航' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('tab', { name: '设置' }))
  expect(screen.getByTestId('settings-scroll')).toHaveProperty('scrollTop', 500)
  expect(within(screen.getByRole('navigation', { name: '设置导航' })).getByRole('button', { name: 'Tab 行为' })).toHaveAttribute('aria-current', 'location')

  await user.click(screen.getByRole('button', { name: '关闭 设置 Tab' }))
  expect(scrollContainer).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  expect(screen.getByTestId('settings-scroll')).toHaveProperty('scrollTop', 0)
  expect(within(screen.getByRole('navigation', { name: '设置导航' })).getByRole('button', { name: '外观' })).toHaveAttribute('aria-current', 'location')
})

test('新 Tab 打开位置默认在末尾，改为当前右侧后立即应用并保存', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const position = screen.getByRole('combobox', { name: '新 Tab 打开位置' })
  expect(position).toHaveDisplayValue('所有 Tab 的末尾')
  await user.selectOptions(position, 'after_current')
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ newTabPosition: 'after_current' })))

  await user.click(screen.getByRole('tab', { name: '资产' }))
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['资产', 'Profile', '设置'])
  await waitFor(() => expect(backend.saveWorkspace).toHaveBeenLastCalledWith({
    activeTabId: 'system:profiles',
    tabs: [{ id: 'system:assets', type: 'assets' }, { id: 'system:profiles', type: 'profiles' }, { id: 'system:settings', type: 'settings' }],
  }))
  await user.click(screen.getByRole('tab', { name: '设置' }))
  await user.selectOptions(screen.getByRole('combobox', { name: '新 Tab 打开位置' }), 'end')
  await user.click(screen.getByRole('button', { name: '关闭 Profile Tab' }))
  await user.click(screen.getByRole('tab', { name: '资产' }))
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['资产', '设置', 'Profile'])
})

test.each(['ssh', 'sftp'] as const)('启动读取右侧插入偏好后，新的 %s Tab 紧跟当前 Tab', async (protocol) => {
  const backend = makeBackend({ bootstrap: vi.fn().mockResolvedValue({
    ...bootstrapState,
    preferences: { ...bootstrapState.preferences, newTabPosition: 'after_current' },
    workspace: { activeTabId: 'system:assets', tabs: [
      { id: 'system:settings', type: 'settings' },
      { id: 'system:assets', type: 'assets' },
      { id: 'system:profiles', type: 'profiles' },
    ] },
  }), getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: protocol, port: 22 }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: protocol === 'ssh' ? '使用 production-web 连接' : '使用 production-web 连接 SFTP' }))
  await waitFor(() => expect(backend.saveWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({
    tabs: [
      expect.objectContaining({ type: 'settings' }),
      expect.objectContaining({ type: 'assets' }),
      expect.objectContaining({ type: protocol }),
      expect.objectContaining({ type: 'profiles' }),
    ],
  })))
  expect(screen.getAllByRole('tab')[2]).toHaveAttribute('aria-selected', 'true')
})

test('Tab 行为设置可隐藏关闭按钮且保留鼠标中键关闭', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  expect(screen.getByRole('button', { name: '关闭 资产 Tab' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: '打开设置' }))

  const section = screen.getByRole('heading', { name: 'Tab 行为' }).closest('section')
  expect(section).not.toBeNull()
  expect(section!.querySelector('.lucide-panel-top-close')).toBeInTheDocument()
  await user.click(within(section!).getByRole('switch', { name: '显示 Tab 关闭按钮' }))

  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({
    showTabCloseButtons: false,
  })))
  expect(screen.queryByRole('button', { name: '关闭 资产 Tab' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '关闭 设置 Tab' })).not.toBeInTheDocument()

  const assetsTab = screen.getByRole('tab', { name: '资产' }).closest('.workspace-tab')
  expect(assetsTab).not.toBeNull()
  fireEvent(assetsTab!, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
  expect(screen.queryByRole('tab', { name: '资产' })).not.toBeInTheDocument()
})

test.each([
  ['Catppuccin Latte', 'catppuccin-latte', '#eff1f5'],
  ['Campbell', 'campbell', '#0c0c0c'],
  ['Tango Light', 'tango-light', '#ffffff'],
  ['Ubuntu-22.04-ColorScheme', 'ubuntu-22-04', '#300a24'],
])('配色下拉按深浅分组，选中 %s 后保存并与字体字号共用预览', async (name, id, background) => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const preview = await screen.findByRole('region', { name: '终端预览' })
  expect(screen.getByLabelText('行高')).toBeInTheDocument()
  expect(screen.getByLabelText('光标样式')).toBeInTheDocument()
  expect(screen.queryByRole('listbox', { name: '终端配色方案' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('combobox', { name: '配色方案 Nord' }))
  const list = screen.getByRole('listbox', { name: '终端配色方案' })
  expect(within(list).getByRole('group', { name: '深色' })).toBeVisible()
  expect(within(list).getByRole('group', { name: '浅色' })).toBeVisible()
  expect(within(list).getAllByRole('option')).toHaveLength(28)
  expect(within(list).getByRole('option', { name: 'Nord' })).toHaveAttribute('aria-selected', 'true')
  expect(within(list).getByRole('option', { name: 'Nord' }).querySelectorAll('.scheme-swatches i')).toHaveLength(16)
  await user.click(within(list).getByRole('option', { name }))
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalColorScheme: id, theme: 'light' })))
  expect(screen.queryByRole('listbox', { name: '终端配色方案' })).not.toBeInTheDocument()
  expect(preview).toHaveTextContent(name)
  expect(preview.querySelector('.terminal-preview-host')).toHaveStyle({ backgroundColor: background })
  await user.selectOptions(screen.getByLabelText('字号'), '18')
  expect(preview).toHaveTextContent('18 px')
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalColorScheme: id, terminalFontSize: 18 })))
})

test('配色下拉支持键盘单选，Escape 和失焦不会保存未确认项', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const control = screen.getByRole('combobox', { name: '配色方案 Nord' })
  control.focus()
  await user.keyboard('{ArrowDown}{End}{Escape}')
  expect(control).toHaveAttribute('aria-expanded', 'false')
  expect(backend.savePreferences).not.toHaveBeenCalled()
  await user.keyboard('{ArrowDown}{End}{Enter}')
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalColorScheme: 'solarized-light' })))
  await user.keyboard('{ArrowDown}{Home}{Tab}')
  expect(screen.queryByRole('listbox', { name: '终端配色方案' })).not.toBeInTheDocument()
  expect(backend.savePreferences).toHaveBeenCalledTimes(1)
})

test('连续调整配色和字号按顺序保存，前一次失败不会覆盖后一次预览', async () => {
  let rejectFirst!: (error: Error) => void
  const savePreferences = vi.fn().mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectFirst = reject })).mockResolvedValue(undefined)
  const backend = makeBackend({ savePreferences })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await screen.findByRole('region', { name: '终端预览' })
  await user.click(screen.getByRole('combobox', { name: '配色方案 Nord' }))
  await user.click(screen.getByRole('option', { name: 'Dracula' }))
  await user.selectOptions(screen.getByLabelText('字号'), '18')
  expect(savePreferences).toHaveBeenCalledTimes(1)
  await act(async () => rejectFirst(new Error('first save failed')))
  await waitFor(() => expect(savePreferences).toHaveBeenCalledTimes(2))
  expect(savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalColorScheme: 'dracula', terminalFontSize: 18 }))
  expect(screen.getByRole('region', { name: '终端预览' })).toHaveTextContent('Dracula · 18 px')
})

test('配色保存失败时恢复已保存方案与预览', async () => {
  const backend = makeBackend({ savePreferences: vi.fn().mockRejectedValue(new Error('cannot save preferences')) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await screen.findByRole('region', { name: '终端预览' })
  await user.click(screen.getByRole('combobox', { name: '配色方案 Nord' }))
  await user.click(screen.getByRole('option', { name: 'Dracula' }))
  await screen.findByText('cannot save preferences')
  expect(screen.getByRole('combobox', { name: '配色方案 Nord' })).toBeVisible()
  expect(screen.getByRole('region', { name: '终端预览' })).toHaveTextContent('Nord')
})

test('SSH 全屏快捷键隔离输入、忽略长按并复用终端，Esc 不退出', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  fireEvent.keyDown(window, { key: 'F11' })
  expect(backend.setWindowFullscreen).not.toHaveBeenCalled()
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  const host = await screen.findByLabelText('production-web SSH 终端')
  const remote = vi.fn()
  host.addEventListener('keydown', remote)
  fireEvent.keyDown(host, { key: 'F11' })
  await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('terminal-fullscreen'))
  expect(remote).not.toHaveBeenCalled()
  expect(document.querySelector('.titlebar')).toHaveAttribute('hidden')
  expect(document.querySelector('.terminal-header')).toHaveAttribute('hidden')
  expect(document.querySelector('.terminal-statusbar')).not.toBeInTheDocument()
  fireEvent.keyDown(host, { key: 'F11', repeat: true })
  fireEvent.keyDown(host, { key: 'Escape' })
  expect(backend.setWindowFullscreen).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(host, { key: 'Enter', altKey: true })
  await waitFor(() => expect(document.querySelector('.app-shell')).not.toHaveClass('terminal-fullscreen'))
  expect(backend.setWindowFullscreen).toHaveBeenLastCalledWith(false)
  expect(screen.getByLabelText('production-web SSH 终端')).toBe(host)
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  expect(backend.writeSSHSession).not.toHaveBeenCalled()
})

test('全屏工具栏开关位于终端行为并保存，关闭后全屏保留工具栏', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const panel = screen.getByRole('heading', { name: '终端行为' }).closest('section')!
  const toggle = within(panel).getByRole('switch', { name: '全屏时隐藏工具栏' })
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  await user.click(toggle)
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalFullscreenHideToolbar: false })))
  await user.click(screen.getByRole('tab', { name: '资产' }))
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  fireEvent.keyDown(window, { key: 'F11' })
  await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('terminal-fullscreen'))
  expect(document.querySelector('.terminal-header')).not.toHaveAttribute('hidden')
  await user.click(screen.getByRole('button', { name: '退出全屏' }))
  await waitFor(() => expect(document.querySelector('.app-shell')).not.toHaveClass('terminal-fullscreen'))
})

test('全屏中快速连接先恢复窗口，切换失败时不打开弹窗', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  fireEvent.keyDown(window, { key: 'F11' })
  await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('terminal-fullscreen'))
  vi.mocked(backend.setWindowFullscreen).mockRejectedValueOnce(new Error('退出全屏失败'))
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
  await screen.findByText('退出全屏失败')
  expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
  await screen.findByRole('dialog', { name: '快速连接' })
  expect(document.querySelector('.app-shell')).not.toHaveClass('terminal-fullscreen')
})

test('全屏工具栏偏好保存失败后恢复最近成功值', async () => {
  const backend = makeBackend({ savePreferences: vi.fn().mockRejectedValue(new Error('fullscreen preference failed')) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await user.click(screen.getByRole('switch', { name: '全屏时隐藏工具栏' }))
  await screen.findByText('fullscreen preference failed')
  expect(screen.getByRole('switch', { name: '全屏时隐藏工具栏' })).toHaveAttribute('aria-checked', 'true')
})

test('SSH 状态栏开关位于终端样式，默认开启，保存后已有会话隐藏且可恢复', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  expect(document.querySelector('.terminal-statusbar')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const panel = screen.getByRole('heading', { name: '终端样式' }).closest('section')!
  const toggle = within(panel).getByRole('switch', { name: '显示 SSH 状态栏' })
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  await user.click(toggle)
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalShowStatusBar: false })))
  await user.click(screen.getByRole('tab', { name: /production-web/ }))
  expect(document.querySelector('.terminal-statusbar')).not.toBeInTheDocument()
  expect(document.querySelector('.terminal-panel')).toHaveClass('terminal-statusbar-hidden')
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await user.click(screen.getByRole('switch', { name: '显示 SSH 状态栏' }))
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalShowStatusBar: true })))
  await user.click(screen.getByRole('tab', { name: /production-web/ }))
  expect(document.querySelector('.terminal-statusbar')).toBeInTheDocument()
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
})

test('SSH 状态栏开关保存失败后还原开启状态', async () => {
  const backend = makeBackend({ savePreferences: vi.fn().mockRejectedValue(new Error('statusbar save failed')) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await user.click(screen.getByRole('switch', { name: '显示 SSH 状态栏' }))
  await screen.findByText('statusbar save failed')
  expect(screen.getByRole('switch', { name: '显示 SSH 状态栏' })).toHaveAttribute('aria-checked', 'true')
})

test('关闭 SSH 状态栏不影响 SFTP 状态栏', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, preferences: { ...bootstrapState.preferences, terminalShowStatusBar: false } }),
    getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }),
    readSFTPDirectory: vi.fn().mockResolvedValue({ path: '/home/deploy', entries: [] }),
  })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接 SFTP' }))
  await waitFor(() => expect(document.querySelector('.sftp-statusbar')).toHaveTextContent('/home/deploy'))
  expect(document.querySelector('.sftp-statusbar')).toHaveTextContent('0 个项目')
})

test('显示滚动条下拉框按顺序提供三种模式，默认仅活跃时显示并保存选择', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const panel = screen.getByRole('heading', { name: '终端样式' }).closest('section')!
  const select = within(panel).getByRole('combobox', { name: '显示滚动条' })
  expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual(['始终显示', '仅活跃时显示', '隐藏'])
  expect(select).toHaveValue('active')
  for (const terminalScrollbarVisibility of ['always', 'hidden', 'active']) {
    await user.selectOptions(select, terminalScrollbarVisibility)
    await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalScrollbarVisibility })))
    expect(select).toHaveValue(terminalScrollbarVisibility)
  }
})

test('行高与光标样式、闪烁在终端样式面板设置并保存', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const stylePanel = screen.getByRole('heading', { name: '终端样式' }).closest('section')!
  const height = within(stylePanel).getByLabelText('行高')
  const cursor = within(stylePanel).getByLabelText('光标样式')
  const blink = within(stylePanel).getByRole('switch', { name: '光标闪烁' })
  expect(height).toHaveValue('1')
  expect(within(height).getAllByRole('option').map((option) => option.textContent)).toEqual(
    Array.from({ length: 11 }, (_, index) => `${(1 + index / 10).toFixed(1)} 倍`),
  )
  expect(cursor).toHaveValue('block')
  expect(blink).toHaveAttribute('aria-checked', 'true')
  expect(cursor.closest('.terminal-style-row')).toContainElement(blink)
  await user.selectOptions(height, '1.5')
  await user.selectOptions(cursor, 'bar')
  await user.click(blink)
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalLineHeight: 1.5, terminalCursorStyle: 'bar', terminalCursorBlink: false })))
  expect(screen.getByRole('region', { name: '终端预览' })).toHaveTextContent('1.5 倍行高')
  await user.selectOptions(cursor, 'quarter_block')
  expect(within(cursor).getByRole('option', { name: '底部方块（¼ 高）' })).toBeInTheDocument()
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ terminalCursorStyle: 'quarter_block', terminalCursorBlink: false })))
})

test('恢复自定义行高与不闪烁光标，保存失败时还原控件和预览', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, preferences: { ...bootstrapState.preferences, terminalLineHeight: 1.25, terminalCursorStyle: 'underline', terminalCursorBlink: false } }),
    savePreferences: vi.fn().mockRejectedValue(new Error('style save failed')),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const preview = await screen.findByRole('region', { name: '终端预览' })
  expect(screen.getByLabelText('行高')).toHaveValue('1.25')
  expect(screen.getByLabelText('光标样式')).toHaveValue('underline')
  expect(screen.getByRole('switch', { name: '光标闪烁' })).toHaveAttribute('aria-checked', 'false')
  await user.selectOptions(screen.getByLabelText('行高'), '2')
  await screen.findByText('style save failed')
  expect(screen.getByLabelText('行高')).toHaveValue('1.25')
  expect(preview).toHaveTextContent('1.25 倍行高')
})

test('终端行为内的下载设置提供四种保存行为并自动保存', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const panel = screen.getByRole('heading', { name: '终端行为' }).closest('section')!
  expect(screen.queryByRole('heading', { name: '文件下载' })).not.toBeInTheDocument()
  expect(within(screen.getByRole('navigation', { name: '设置导航' })).queryByRole('button', { name: '文件下载' })).not.toBeInTheDocument()
  const mode = within(panel).getByRole('combobox', { name: '下载保存位置' })
  expect(mode).toHaveValue('ask')
  expect(within(mode).getAllByRole('option')).toHaveLength(4)
  for (const downloadMode of ['automatic', 'remember', 'custom', 'ask']) {
    await user.selectOptions(mode, downloadMode)
    await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ downloadMode })))
  }
})

test('指定下载目录支持手工输入、文件夹选择和取消选择', async () => {
  const chooseDownloadFolder = vi.fn().mockResolvedValueOnce('D:/接收文件').mockResolvedValueOnce('')
  const backend = makeBackend({ chooseDownloadFolder })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  expect(screen.queryByLabelText('指定目录')).not.toBeInTheDocument()
  const panel = screen.getByRole('heading', { name: '终端行为' }).closest('section')!
  await user.selectOptions(within(panel).getByLabelText('下载保存位置'), 'custom')
  expect(within(panel).getByLabelText('指定目录')).toBeVisible()
  await user.type(screen.getByLabelText('指定目录'), 'D:/download')
  await user.tab()
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ downloadMode: 'custom', downloadDirectory: 'D:/download' })))
  await user.click(screen.getByRole('button', { name: '选择文件夹' }))
  await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ downloadDirectory: 'D:/接收文件' })))
  expect(screen.getByLabelText('指定目录')).toHaveValue('D:/接收文件')
  const count = vi.mocked(backend.savePreferences).mock.calls.length
  await user.click(screen.getByRole('button', { name: '选择文件夹' }))
  expect(backend.savePreferences).toHaveBeenCalledTimes(count)
  expect(screen.getByLabelText('指定目录')).toHaveValue('D:/接收文件')
})

test('鼠标右键与字号使用一致的横向布局并可切换为上下文菜单', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<><style>{appStyles}</style><App backend={backend} /></>)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const stylePanel = screen.getByRole('heading', { name: '终端样式' }).closest('section')!
  const behaviorPanel = screen.getByRole('heading', { name: '终端行为' }).closest('section')!
  expect(stylePanel.parentElement).toBe(behaviorPanel.parentElement)
  expect(within(stylePanel).queryByLabelText('鼠标右键')).not.toBeInTheDocument()

  const rightClick = screen.getByRole('combobox', { name: '鼠标右键' })
  const fontSizeRow = screen.getByLabelText('字号').parentElement!
  expect(rightClick.parentElement).toHaveStyle({
    display: 'grid',
    gridTemplateColumns: getComputedStyle(fontSizeRow).gridTemplateColumns,
  })
  expect(rightClick.previousElementSibling).toContainElement(screen.getByText('鼠标右键', { selector: 'label' }))
  expect(rightClick).toHaveAccessibleDescription('打开上下文菜单后，右键提供复制和粘贴操作。')
  await user.selectOptions(rightClick, 'context_menu')

  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({
    terminalRightClickAction: 'context_menu',
  })))

  const warningSwitch = screen.getByRole('switch', { name: '多行粘贴警告' })
  expect(warningSwitch).toHaveAttribute('aria-checked', 'true')
  await user.click(warningSwitch)
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({
    terminalWarnOnMultiLinePaste: false,
  })))

  const copySwitch = within(behaviorPanel).getByRole('switch', { name: '选中文本时按回车复制' })
  expect(copySwitch).toHaveAttribute('aria-checked', 'true')
  await user.click(copySwitch)
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalCopyOnEnter: false })))
  expect(copySwitch).toHaveAttribute('aria-checked', 'false')
  await user.click(copySwitch)
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalCopyOnEnter: true })))
})

test('下拉选择数字开头的系统字体后，保存原名并向 SSH 和预览传入有效字体设置', async () => {
  terminalOptions.length = 0
  const backend = makeBackend({ listMonospaceFonts: vi.fn().mockResolvedValue(['0xProto Nerd Font Mono']) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(terminalOptions).toHaveLength(1))
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await screen.findByRole('region', { name: '终端预览' })
  await user.click(screen.getByRole('button', { name: '展开字体列表' }))
  await user.click(await screen.findByRole('option', { name: '0xProto Nerd Font Mono' }))
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalFontFamily: '0xProto Nerd Font Mono' })))
  expect(screen.getByLabelText('字体')).toHaveValue('0xProto Nerd Font Mono')
  expect(terminalOptions).toHaveLength(3)
  for (const options of terminalOptions.slice(1)) expect(options.fontFamily).toBe('"0xProto Nerd Font Mono"')
  await user.click(screen.getByRole('tab', { name: /production-web/ }))
  expect(terminalOptions.at(-1)?.fontFamily).toBe('"0xProto Nerd Font Mono"')
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
})

test('设置页列出系统等宽字体并允许输入过滤后保存', async () => {
  const listMonospaceFonts = vi.fn().mockResolvedValue(['Menlo', 'JetBrains Mono', 'Fira Code'])
  const backend = makeBackend({ listMonospaceFonts })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await waitFor(() => expect(listMonospaceFonts).toHaveBeenCalledTimes(1))

  const fontInput = screen.getByLabelText('字体')
  expect(fontInput).toHaveRole('combobox')
  await user.click(screen.getByRole('button', { name: '展开字体列表' }))
  const listbox = screen.getByRole('listbox', { name: '系统等宽字体' })
  expect(within(listbox).getAllByRole('option')).toHaveLength(4)
  expect(within(listbox).getByRole('option', { name: /monospace.*系统默认/ })).toBeVisible()
  expect(within(listbox).getByRole('option', { name: 'Fira Code' })).toBeVisible()
  expect(within(listbox).getByRole('option', { name: 'Menlo' })).toBeVisible()
  expect(within(listbox).getByRole('option', { name: 'JetBrains Mono' })).toHaveAttribute('aria-selected', 'true')

  await user.click(fontInput)
  await user.clear(fontInput)
  await user.type(fontInput, 'Fira')
  expect(within(listbox).getByRole('option', { name: 'Fira Code' })).toBeVisible()
  expect(within(listbox).queryByRole('option', { name: 'Menlo' })).not.toBeInTheDocument()
  expect(backend.savePreferences).not.toHaveBeenCalled()
  await user.click(within(listbox).getByRole('option', { name: 'Fira Code' }))
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({
    terminalFontFamily: 'Fira Code',
  })))
})

test('系统字体枚举失败时保留 monospace 和手工字体输入', async () => {
  const backend = makeBackend({ listMonospaceFonts: vi.fn().mockRejectedValue(new Error('unsupported')) })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))

  const fontInput = screen.getByLabelText('字体')
  await user.click(screen.getByRole('button', { name: '展开字体列表' }))
  const listbox = await screen.findByRole('listbox', { name: '系统等宽字体' })
  expect(within(listbox).getByRole('option', { name: /monospace.*系统默认/ })).toBeVisible()

  await user.click(fontInput)
  await user.clear(fontInput)
  await user.type(fontInput, 'Custom Mono')
  await user.click(within(listbox).getByRole('option', { name: '使用 “Custom Mono”' }))
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({
    terminalFontFamily: 'Custom Mono',
  })))
})

test('字体 Combobox 支持键盘选择和 Escape 撤销过滤', async () => {
  const backend = makeBackend({ listMonospaceFonts: vi.fn().mockResolvedValue(['Menlo']) })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  const fontInput = screen.getByLabelText('字体')

  await user.click(fontInput)
  await user.keyboard('{ArrowDown}{Enter}')
  await waitFor(() => expect(backend.savePreferences).toHaveBeenCalledWith(expect.objectContaining({
    terminalFontFamily: 'monospace',
  })))

  await user.click(fontInput)
  await user.clear(fontInput)
  await user.type(fontInput, 'Men')
  await user.keyboard('{Escape}')
  expect(fontInput).toHaveValue('monospace')
  expect(backend.savePreferences).toHaveBeenCalledTimes(1)
})

test('路由 SSH 状态、输出和主机密钥确认事件', async () => {
  let stateHandler: (event: SessionState) => void = () => undefined
  let outputHandler: (event: SessionOutput) => void = () => undefined
  let hostKeyHandler: (event: HostKeyPrompt) => void = () => undefined
  const backend = makeBackend({
    onSessionState: vi.fn((handler) => { stateHandler = handler; return () => undefined }),
    onSessionOutput: vi.fn((handler) => { outputHandler = handler; return () => undefined }),
    onHostKeyPrompt: vi.fn((handler) => { hostKeyHandler = handler; return () => undefined }),
  })
  const user = userEvent.setup()
  terminalWrites.length = 0
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })

  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalled())
  act(() => stateHandler({
    id: 'session-1', status: 'active', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }))
  act(() => outputHandler({ id: 'session-1', data: 'hello from ssh\r\n' }))
  await waitFor(() => expect(terminalWrites).toContain('hello from ssh\r\n'))

  act(() => hostKeyHandler({ id: 'host-key-1', host: 'gateway.example.test:22', fingerprint: 'SHA256:abc123' }))
  expect(await screen.findByRole('dialog', { name: '确认新的 SSH Gateway' })).toHaveTextContent('SHA256:abc123')
  await user.click(screen.getByRole('button', { name: '拒绝' }))
  await waitFor(() => expect(backend.resolveSSHHostKey).toHaveBeenCalledWith('host-key-1', false))
})

test('终端历史达到上限后仍连续显示新的输出', async () => {
  let outputHandler: (event: SessionOutput) => void = () => undefined
  const backend = makeBackend({ onSessionOutput: handler => { outputHandler = handler; return () => undefined } })
  const user = userEvent.setup()
  terminalWrites.length = 0
  render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalled())
  act(() => outputHandler({ id: 'session-1', data: 'x'.repeat(1024 * 1024) }))
  await waitFor(() => expect(terminalWrites.some(text => text.length === 1024 * 1024)).toBe(true))
  act(() => outputHandler({ id: 'session-1', data: 'after-limit\r\n' }))
  await waitFor(() => expect(terminalWrites).toContain('after-limit\r\n'))
  act(() => outputHandler({ id: 'session-1', data: 'after-limit\r\n' }))
  await waitFor(() => expect(terminalWrites.filter(text => text === 'after-limit\r\n')).toHaveLength(2))
})

test('并发主机密钥确认按顺序处理，迟到的决定不清除下一项', async () => {
  let prompt: (event: HostKeyPrompt) => void = () => undefined
  let finish!: () => void
  const backend = makeBackend({
    onHostKeyPrompt: handler => { prompt = handler; return () => undefined },
    resolveSSHHostKey: vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve })).mockResolvedValue(undefined),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  act(() => prompt({ id: 'first', host: 'first.test:22', fingerprint: 'SHA256:first' }))
  act(() => prompt({ id: 'second', host: 'second.test:22', fingerprint: 'SHA256:second' }))
  expect(screen.getByRole('dialog', { name: '确认新的 SSH Gateway' })).toHaveTextContent('SHA256:first')
  await user.click(screen.getByRole('button', { name: '拒绝' }))
  act(() => prompt({ id: 'third', host: 'third.test:22', fingerprint: 'SHA256:third' }))
  await act(async () => finish())
  expect(await screen.findByRole('dialog', { name: '确认新的 SSH Gateway' })).toHaveTextContent('SHA256:second')
  await user.click(screen.getByRole('button', { name: '拒绝' }))
  await waitFor(() => expect(backend.resolveSSHHostKey).toHaveBeenCalledWith('second', false))
  expect(await screen.findByRole('dialog', { name: '确认新的 SSH Gateway' })).toHaveTextContent('SHA256:third')
})

test('Profile 卡片启用后重新读取相同 Asset ID 的授权详情', async () => {
  const state = { ...bootstrapState, profiles: [...bootstrapState.profiles, { ...bootstrapState.profiles[0], name: 'staging' }] }
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue(state),
    getAsset: vi.fn(async request => ({ ...assetDetail, protocols: request.profile === 'staging' ? [] : assetDetail.protocols })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('button', { name: '使用 production-web 连接' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  const card = screen.getByRole('heading', { name: 'staging' }).closest('article')!
  await user.click(within(card).getByRole('button', { name: '启用' }))
  await user.click(screen.getByRole('button', { name: '打开资产' }))
  await waitFor(() => expect(backend.getAsset).toHaveBeenCalledWith(expect.objectContaining({ profile: 'staging', asset: 'asset-1' })))
  expect(await screen.findByText('当前没有可用的授权协议。')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '使用 production-web 连接' })).not.toBeInTheDocument()
})

test('已失效的主机密钥确认不会挡住下一条请求', async () => {
  let prompt: (event: HostKeyPrompt) => void = () => undefined
  const backend = makeBackend({
    onHostKeyPrompt: handler => { prompt = handler; return () => undefined },
    resolveSSHHostKey: vi.fn().mockRejectedValueOnce(new Error('SSH host key prompt is not pending')).mockResolvedValue(undefined),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  act(() => {
    prompt({ id: 'expired', host: 'expired.test:22', fingerprint: 'SHA256:expired' })
    prompt({ id: 'next', host: 'next.test:22', fingerprint: 'SHA256:next' })
  })
  await user.click(screen.getByRole('button', { name: '拒绝' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('not pending')
  expect(screen.getByRole('dialog', { name: '确认新的 SSH Gateway' })).toHaveTextContent('SHA256:next')
})

test('远端断开后保留 SSH Tab 并追加 Enter 重连提示', async () => {
  let stateHandler: (event: SessionState) => void = () => undefined
  const backend = makeBackend({
    onSessionState: vi.fn((handler) => { stateHandler = handler; return () => undefined }),
  })
  const user = userEvent.setup()
  terminalWrites.length = 0
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await screen.findByRole('tab', { name: /production-web/ })

  act(() => stateHandler({
    id: 'session-1', status: 'active', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }))
  act(() => stateHandler({
    id: 'session-1', status: 'closed', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }))

  expect(screen.getByRole('tab', { name: /production-web/ })).toBeInTheDocument()
  await waitFor(() => expect(terminalWrites.join('')).toContain('Connection closed.\r\n\r\nPress Enter to reconnect ...'))
  await waitFor(() => expect(backend.closeSSHSession).toHaveBeenCalledWith('session-1'))
})

test('StartSSHSession 返回前到达的失败事件不会丢失', async () => {
  let stateHandler: (event: SessionState) => void = () => undefined
  terminalWrites.length = 0
  const earlyFailure: SessionState = {
    id: 'session-1', status: 'failed', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: 'connection refused',
  }
  const backend = makeBackend({
    onSessionState: vi.fn((handler) => { stateHandler = handler; return () => undefined }),
    startSSHSession: vi.fn(async () => {
      stateHandler(earlyFailure)
      return { ...earlyFailure, status: 'connecting' as const, error: '' }
    }),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })

  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))

  await waitFor(() => expect(terminalWrites.join('')).toContain('Connection closed.\r\n\r\nPress Enter to reconnect ...'))
  expect(screen.getByText('failed')).toBeInTheDocument()
})

test('远端断开与关闭确认并发时仍能关闭 SSH Tab', async () => {
  let stateHandler: (event: SessionState) => void = () => undefined
  const closeSSHSession = vi.fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValue(new Error('session not found'))
  const backend = makeBackend({
    closeSSHSession,
    onSessionState: vi.fn((handler) => { stateHandler = handler; return () => undefined }),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })

  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  act(() => stateHandler({
    id: 'session-1', status: 'active', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }))
  await user.click(await screen.findByRole('button', { name: '关闭 production-web Tab' }))
  const dialog = await screen.findByRole('dialog', { name: '关闭 SSH Tab' })

  act(() => stateHandler({
    id: 'session-1', status: 'closed', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }))
  await waitFor(() => expect(closeSSHSession).toHaveBeenCalledTimes(1))
  await user.click(within(dialog).getByRole('button', { name: '关闭 Tab' }))

  await waitFor(() => expect(screen.queryByRole('tab', { name: /production-web/ })).not.toBeInTheDocument())
  expect(closeSSHSession).toHaveBeenCalledTimes(1)
})

test('顶部上下文选择器和资产菜单点击外部后关闭', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  const heading = await screen.findByRole('heading', { name: '资产' })

  expect(screen.queryByRole('combobox', { name: '当前 Organization' })).not.toBeInTheDocument()
  await user.click(await screen.findByRole('button', { name: '当前 Organization：研发中心' }))
  expect(screen.getByRole('listbox', { name: '当前 Organization' })).toBeInTheDocument()
  await user.click(heading)
  expect(screen.queryByRole('listbox', { name: '当前 Organization' })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: '筛选' }))
  expect(screen.getByRole('group', { name: '当前页 Alias 筛选' })).toBeInTheDocument()
  await user.click(heading)
  expect(screen.queryByRole('group', { name: '当前页 Alias 筛选' })).not.toBeInTheDocument()

  await user.click(screen.getByLabelText('prod-web-01 更多操作'))
  expect(screen.getByRole('menuitem', { name: '创建 Alias' })).toBeInTheDocument()
  await user.click(heading)
  expect(screen.queryByRole('menuitem', { name: '创建 Alias' })).not.toBeInTheDocument()
})

test('Profile 和 Organization 上下文只在资产界面显示', async () => {
  const user = userEvent.setup()
  render(<App backend={makeBackend()} />)

  await screen.findByRole('heading', { name: '资产' })
  expect(screen.getByRole('button', { name: '当前 Profile：production' })).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: '当前 Organization：研发中心' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /快速连接/ })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  expect(screen.queryByRole('button', { name: '当前 Profile：production' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '当前 Organization：研发中心' })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: '打开设置' }))
  expect(screen.queryByRole('button', { name: '当前 Profile：production' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '当前 Organization：研发中心' })).not.toBeInTheDocument()
})

test('Tab 栏新建连接和全局快捷键直接打开快速连接', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  expect(await screen.findByRole('dialog', { name: '快速连接' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '资产' })).toBeInTheDocument()

  await user.click(within(screen.getByRole('dialog', { name: '快速连接' })).getByRole('button', { name: '关闭' }))
  await user.click(screen.getByRole('button', { name: '打开设置' }))
  await user.keyboard('{Control>}k{/Control}')
  expect(await screen.findByRole('dialog', { name: '快速连接' })).toBeInTheDocument()
})

test('快速连接复用资产页已有数据并在本地筛选', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = await screen.findByRole('dialog', { name: '快速连接' })

  expect(await within(dialog).findByText('production-web')).toBeInTheDocument()
  expect(backend.quickSearch).not.toHaveBeenCalled()

  await user.type(within(dialog).getByPlaceholderText('名称、地址、Asset ID、Alias 或标签'), 'missing')
  expect(within(dialog).getByText('没有匹配结果')).toBeInTheDocument()
  await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 220)) })
  expect(backend.quickSearch).not.toHaveBeenCalled()
})

test('快速连接按标签查询未加载的资产，跨字段匹配且仅凭标签命中时保留资产入口', async () => {
  const extra = { ...assetDetail, id: 'outside', name: 'offpage', aliases: [{ ...assetDetail.aliases[0], asset: 'outside', name: 'solo' }] }
  const backend = makeBackend({
    listTags: vi.fn().mockResolvedValue({
      revision: 1,
      definitions: [{ id: 'use', name: '用途', type: 'string', multi: true, color: '#456789', scopes: [], options: [] }],
      records: { outside: { use: ['Order API', '10.0.1.1', 'production'] }, invisible: { use: ['10.0.1.1'] } },
    }),
    getAsset: vi.fn(async ({ asset }) => asset === 'outside' ? extra : assetDetail),
    quickSearch: vi.fn().mockResolvedValue([extra]),
  })
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  fireEvent.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
  const input = dialog.getByRole('combobox')
  fireEvent.change(input, { target: { value: '10.0.1.1' } })
  expect(await dialog.findByText('offpage')).toBeVisible()
  expect(dialog.getByText('用途: 10.0.1.1')).toBeVisible()
  expect(dialog.getAllByRole('row')).toHaveLength(1)
  expect(dialog.queryByText('solo')).not.toBeInTheDocument()
  expect(backend.listAssetsByIDs).not.toHaveBeenCalled()
  expect(backend.quickSearch).toHaveBeenCalledWith({ profile: 'production', organization: 'org-1', query: '10.0.1.1', limit: 20 })
  fireEvent.change(input, { target: { value: 'production' } })
  expect(dialog.getAllByRole('row')[0]).toHaveTextContent('offpage')
  fireEvent.change(input, { target: { value: 'solo "Order API"' } })
  expect(await dialog.findByText('solo')).toBeVisible()
  expect(dialog.getAllByRole('row')).toHaveLength(1)
  await waitFor(() => expect(backend.quickSearch).toHaveBeenCalledWith(expect.objectContaining({ query: 'solo "Order API"' })))
  fireEvent.change(input, { target: { value: 'solo "Order API' } })
  expect(dialog.getByText(/双引号尚未闭合/)).toBeVisible()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(backend.startSSHSession).not.toHaveBeenCalled()
})

test('快速连接按别名搜索时复用同一目标的补查结果，每次发起连接时重读详情', async () => {
  const id = '837ec401-ebd6-47f3-b594-b9916ec08e9f'
  const aliases = ['production-db', 'production-db-admin'].map(name => ({
    name, asset: id, account: 'account-1', organization: 'org-1',
  }))
  const getAsset = vi.fn(async ({ asset }: { asset: string }) =>
    asset === id ? { ...assetDetail, id, name: 'database', aliases } : assetDetail)
  const backend = makeBackend({
    listAssets: vi.fn().mockResolvedValue({ ...assetPage, count: 101 }),
    listAliases: vi.fn().mockResolvedValue([...assetPage.results[0].aliases, ...aliases]),
    getAsset,
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  for (const [index, query] of ['PRODUCTION', 'production-db-admin'].entries()) {
    await user.click(screen.getByRole('button', { name: '新建连接' }))
    const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
    const search = dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
    await user.clear(search)
    await user.type(search, query)
    if (index === 0) expect(await dialog.findByText('production-web')).toBeInTheDocument()
    const match = await dialog.findByText('production-db-admin')
    expect(getAsset.mock.calls.filter(([request]) => request.asset === id)).toHaveLength(index + 1)
    await user.click(match)
    await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledTimes(index + 1))
  }
  expect(getAsset.mock.calls.filter(([request]) => request.asset === id)).toHaveLength(3)
  expect(backend.quickSearch).not.toHaveBeenCalled()
  expect(backend.listAssets).toHaveBeenCalledTimes(1)
})

test('别名补查失败时仍显示其他匹配，再次搜索会重试失败目标', async () => {
  const aliases = ['team-one', 'team-two'].map((name, i) => ({
    name, asset: `db-${i}`, account: '', organization: 'org-1',
  }))
  let offline = true
  const getAsset = vi.fn(async ({ asset }: { asset: string }) => {
    const alias = aliases.find(item => item.asset === asset)
    if (!alias) return assetDetail
    if (asset === 'db-0' && offline) throw new Error('查询资产失败')
    return { ...assetDetail, id: asset, aliases: [alias] }
  })
  const backend = makeBackend({ getAsset, listAliases: vi.fn().mockResolvedValue(aliases) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
  const search = dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
  await user.type(search, 'team')
  expect(await dialog.findByText('team-two')).toBeInTheDocument()
  expect(dialog.queryByText('team-one')).not.toBeInTheDocument()
  expect(screen.getByText('查询资产失败')).toBeInTheDocument()
  offline = false
  await user.type(search, '-one')
  expect(await dialog.findByText('team-one')).toBeInTheDocument()
  expect(getAsset.mock.calls.filter(([r]) => r.asset === 'db-0')).toHaveLength(2)
})

test('没有已加载资产时合并关键词和本地别名命中，补查成功后复用详情', async () => {
  const alias = { name: 'production-db', asset: 'db-id', organization: 'org-1', account: '' }
  const detail = { ...assetDetail, id: alias.asset, name: 'database', aliases: [alias] }
  const backend = makeBackend({
    listAssets: vi.fn().mockResolvedValue({ ...assetPage, count: 0, results: [] }),
    listAliases: vi.fn().mockResolvedValue([alias]),
    quickSearch: vi.fn().mockResolvedValue(assetPage.results),
    getAsset: vi.fn(async ({ asset }) => asset === alias.asset ? detail : assetDetail),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
  const search = dialog.getByRole('combobox', { name: '搜索资产或别名' })
  await user.type(search, 'production')
  expect(await dialog.findByText(alias.name)).toBeInTheDocument()
  expect(dialog.getByText('production-web')).toBeInTheDocument()
  expect(backend.quickSearch).toHaveBeenCalledWith({ profile: 'production', organization: 'org-1', query: 'production', limit: 20 })
  await user.clear(search)
  await user.type(search, alias.name)
  expect(await dialog.findByText(alias.name)).toBeInTheDocument()
  expect(vi.mocked(backend.getAsset).mock.calls.filter(([r]) => r.asset === alias.asset)).toHaveLength(1)
})

test('宽泛别名搜索重复打开时复用首批结果，完整别名可定位批次外的目标', async () => {
  const aliases = Array.from({ length: 22 }, (_, index) => ({
    name: `node-${index}`, asset: `off-page-${index}`, organization: 'org-1', account: '',
  }))
  const getAsset = vi.fn(async ({ asset }: { asset: string }) => {
    const alias = aliases.find(item => item.asset === asset)
    return alias ? { ...assetDetail, name: asset, id: asset, aliases: [alias] } : assetDetail
  })
  const backend = makeBackend({ listAliases: vi.fn().mockResolvedValue(aliases), getAsset })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  for (const [index, query] of ['node', 'node', 'node-21'].entries()) {
    await user.click(screen.getByRole('button', { name: '新建连接' }))
    const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
    await user.type(dialog.getByRole('combobox', { name: '搜索资产或别名' }), query)
    expect(await dialog.findByText(index === 2 ? 'node-21' : 'node-19')).toBeInTheDocument()
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 200)) })
    expect(getAsset.mock.calls.filter(([r]) => r.asset.startsWith('off-page-'))).toHaveLength(index === 2 ? 21 : 20)
    await user.click(dialog.getByRole('button', { name: '关闭' }))
  }
})

test('关闭快速连接后到达的别名详情不写入缓存', async () => {
  const alias = { name: 'late-db', asset: 'late-asset', organization: 'org-1', account: '' }
  const detail = { ...assetDetail, id: alias.asset, aliases: [alias] }
  let finish!: (value: AssetDetail) => void
  const delayed = new Promise<AssetDetail>(resolve => { finish = resolve })
  const getAsset = vi.fn(async ({ asset }: { asset: string }) => asset === alias.asset ? delayed : assetDetail)
  const backend = makeBackend({ getAsset, listAliases: vi.fn().mockResolvedValue([alias]) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const first = within(await screen.findByRole('dialog', { name: '快速连接' }))
  await user.type(first.getByRole('combobox', { name: '搜索资产或别名' }), alias.name)
  await waitFor(() => expect(getAsset).toHaveBeenCalledWith(expect.objectContaining({ asset: alias.asset })))
  await user.click(first.getByRole('button', { name: '关闭' }))
  await act(async () => finish(detail))
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const next = within(await screen.findByRole('dialog', { name: '快速连接' }))
  expect(next.queryByText(alias.name)).not.toBeInTheDocument()
  await user.type(next.getByRole('combobox', { name: '搜索资产或别名' }), alias.name)
  expect(await next.findByText(alias.name)).toBeInTheDocument()
  expect(getAsset.mock.calls.filter(([r]) => r.asset === alias.asset)).toHaveLength(2)
})

test.each(['搜索命中', '搜索无结果', 'Alias 筛选'])('快速连接搜索全部已加载资产，不受资产页%s影响', async (filter) => {
  const secondAsset = { ...assetPage.results[0], id: 'asset-2', name: 'database', address: '10.0.0.2', aliases: [] }
  const allAssets = [...assetPage.results, secondAsset]
  const backend = makeBackend({
    listAssets: vi.fn(async ({ search }) => {
      const results = search === 'missing' ? [] : search ? assetPage.results : allAssets
      return { ...assetPage, count: results.length, results }
    }),
    getAsset: vi.fn(async ({ asset }) => ({ ...assetDetail, ...allAssets.find(item => item.id === asset) })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-2')
  const assetSearch = screen.getByRole('searchbox', { name: '搜索资产或 Alias' })
  if (filter === 'Alias 筛选') {
    await user.click(screen.getByTestId('asset-row-asset-2'))
    await user.click(screen.getByRole('button', { name: '筛选' }))
    await user.click(screen.getByRole('radio', { name: '已有 Alias' }))
    expect(screen.getByRole('complementary', { name: '资产详情' })).toHaveTextContent('prod-web-01')
  } else {
    await user.type(assetSearch, filter === '搜索无结果' ? 'missing' : 'prod')
  }
  await waitFor(() => expect(screen.queryByTestId('asset-row-asset-2')).not.toBeInTheDocument())
  const listCalls = vi.mocked(backend.listAssets).mock.calls.length
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
  const quickSearch = dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
  for (const query of ['database', '10.0.0.2', 'asset-2']) {
    await user.clear(quickSearch)
    await user.type(quickSearch, query)
    expect(await dialog.findByText('database')).toBeInTheDocument()
  }
  await user.clear(quickSearch)
  await user.type(quickSearch, 'production-web')
  expect(await dialog.findByText('production-web')).toBeInTheDocument()
  expect(dialog.queryByText('web-any')).not.toBeInTheDocument()
  expect(backend.quickSearch).not.toHaveBeenCalled()
  expect(backend.listAssets).toHaveBeenCalledTimes(listCalls)
  await user.click(dialog.getByRole('button', { name: '关闭' }))
  expect(assetSearch).toHaveValue(filter === 'Alias 筛选' ? '' : filter === '搜索无结果' ? 'missing' : 'prod')
  expect(screen.queryByTestId('asset-row-asset-2')).not.toBeInTheDocument()
})

test('快速连接搜索已加载的各页资产，并可连接当前页以外的别名', async () => {
  const results = Array.from({ length: 101 }, (_, index) => ({
    ...assetPage.results[0], id: `asset-${index + 1}`, name: `server-${index + 1}`,
    aliases: index === 0 ? assetPage.results[0].aliases : [],
  }))
  const backend = makeBackend({
    listAssets: vi.fn(async ({ offset, limit }) => ({
      ...assetPage, count: results.length, offset, limit, results: results.slice(offset, offset + limit),
    })),
    getAsset: vi.fn(async ({ asset }) => ({ ...assetDetail, ...results.find(item => item.id === asset) })),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByText('1–100 / 101')
  await user.click(screen.getByRole('button', { name: '下一页' }))
  await screen.findByText('101–101 / 101')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(await screen.findByRole('dialog', { name: '快速连接' }))
  const quickSearch = dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
  await user.type(quickSearch, 'server-101')
  expect(await dialog.findByText('server-101')).toBeInTheDocument()
  await user.clear(quickSearch)
  await user.type(quickSearch, 'production-web')
  expect(await dialog.findByText('production-web')).toBeInTheDocument()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({
    target: 'production-web', profile: 'production', organization: 'org-1', account: 'account-1',
  })))
  expect(backend.quickSearch).not.toHaveBeenCalled()
})

test('资产页没有数据时快速连接才请求 API', async () => {
  const emptyPage: AssetPage = { ...assetPage, count: 0, aliasCount: 0, results: [] }
  const backend = makeBackend({
    listAssets: vi.fn().mockResolvedValue(emptyPage),
    quickSearch: vi.fn().mockResolvedValue(assetPage.results),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await waitFor(() => expect(backend.listAssets).toHaveBeenCalled())
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = await screen.findByRole('dialog', { name: '快速连接' })

  expect(await within(dialog).findByText('production-web')).toBeInTheDocument()
  expect(backend.quickSearch).toHaveBeenCalledWith({
    profile: 'production', organization: 'org-1', query: '', limit: 20,
  })
})

test.each(['Profile', 'Organization'])('快速连接在切换 %s 后清空已加载资产', async (context) => {
  let finishReload!: (state: BootstrapState) => void
  const initialState = { ...bootstrapState, profiles: [...bootstrapState.profiles, { ...bootstrapState.profiles[0], name: 'staging' }] }
  const nextProfile = context === 'Profile' ? 'staging' : 'production'
  const nextOrganization = context === 'Organization' ? 'org-2' : 'org-1'
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValueOnce(initialState).mockImplementation(() => new Promise(resolve => { finishReload = resolve })),
    listOrganizations: vi.fn().mockResolvedValue([{ id: 'org-1', name: '研发中心' }, { id: 'org-2', name: '测试中心' }]),
    listAssets: vi.fn(async ({ profile, organization }) => profile === 'production' && organization === 'org-1'
      ? assetPage : { ...assetPage, count: 0, results: [] }),
    quickSearch: vi.fn().mockResolvedValue([]),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.type(screen.getByRole('searchbox', { name: '搜索资产或 Alias' }), 'prod')
  await waitFor(() => expect(backend.listAssets).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'prod' })))
  await user.click(screen.getByRole('button', { name: context === 'Profile' ? '当前 Profile：production' : '当前 Organization：研发中心' }))
  await user.click(screen.getByRole('option', { name: context === 'Profile' ? 'staging' : '测试中心' }))
  await waitFor(() => expect(backend.bootstrap).toHaveBeenCalledTimes(2))
  await act(async () => finishReload({
    ...initialState, currentProfile: nextProfile, currentOrganization: nextOrganization,
    profiles: initialState.profiles.map(item => item.name === nextProfile ? { ...item, organization: nextOrganization } : item),
  }))
  await waitFor(() => expect(backend.listAssets).toHaveBeenLastCalledWith(expect.objectContaining({ profile: nextProfile, organization: nextOrganization })))
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const quick = within(await screen.findByRole('dialog', { name: '快速连接' }))
  expect(quick.queryByText('production-web')).not.toBeInTheDocument()
  await waitFor(() => expect(backend.quickSearch).toHaveBeenCalledWith(expect.objectContaining({ profile: nextProfile, organization: nextOrganization })))
})

test('旧 Profile 的快速搜索迟到结果不能覆盖新 Profile', async () => {
  let finish!: (assets: typeof assetPage.results) => void
  const state = { ...bootstrapState, profiles: [...bootstrapState.profiles, { ...bootstrapState.profiles[0], name: 'staging' }] }
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue(state),
    listAssets: vi.fn().mockResolvedValue({ ...assetPage, count: 0, results: [] }),
    quickSearch: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue([]),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  await waitFor(() => expect(backend.quickSearch).toHaveBeenCalledTimes(1))
  await user.click(within(screen.getByRole('dialog', { name: '快速连接' })).getByRole('button', { name: '关闭' }))
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  await user.click(within(screen.getByRole('heading', { name: 'staging' }).closest('article')!).getByRole('button', { name: '启用' }))
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  await waitFor(() => expect(backend.quickSearch).toHaveBeenCalledWith(expect.objectContaining({ profile: 'staging' })))
  await act(async () => finish(assetPage.results))
  expect(within(screen.getByRole('dialog', { name: '快速连接' })).queryByText('production-web')).not.toBeInTheDocument()
})

test('创建 Alias 后局部更新并保留已有账号显示缓存', async () => {
  const secondAsset = { id: 'asset-2', name: 'new-server', address: '10.0.0.2', type: 'Linux', category: 'Host', aliases: [] }
  const pageWithEmptyAsset: AssetPage = { ...assetPage, count: 2, results: [...assetPage.results, secondAsset] }
  const secondDetail: AssetDetail = { ...secondAsset, accounts: assetDetail.accounts, protocols: assetDetail.protocols }
  const createdAlias = { name: 'new-alias', asset: 'asset-2', account: 'account-2', organization: 'org-1' }
  const backend = makeBackend({
    listAssets: vi.fn().mockResolvedValue(pageWithEmptyAsset),
    getAsset: vi.fn(({ asset }) => Promise.resolve(asset === 'asset-2' ? secondDetail : assetDetail)),
    createAlias: vi.fn().mockResolvedValue(createdAlias),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  const firstAccount = await screen.findByLabelText('production-web 默认账号')
  await waitFor(() => expect(firstAccount).toHaveDisplayValue('deploy'))
  const callsBeforeCreate = vi.mocked(backend.listAssets).mock.calls.length
  await user.click(within(screen.getByTestId('asset-row-asset-2')).getByLabelText('创建 Alias'))
  const dialog = await screen.findByRole('dialog', { name: '创建 Alias' })
  await user.type(within(dialog).getByLabelText('Alias 名称'), 'new-alias')
  await waitFor(() => expect(within(dialog).getByLabelText('默认账号')).toHaveDisplayValue('连接时询问'))
  await user.selectOptions(within(dialog).getByLabelText('默认账号'), 'account-2')
  await user.click(within(dialog).getByRole('button', { name: '保存 Alias' }))

  expect(await within(screen.getByTestId('asset-row-asset-2')).findByText('new-alias')).toBeInTheDocument()
  expect(within(screen.getByRole('complementary', { name: '资产详情' })).getByText('new-alias')).toBeInTheDocument()
  expect(screen.getByLabelText('production-web 默认账号')).toHaveDisplayValue('deploy')
  expect(backend.listAssets).toHaveBeenCalledTimes(callsBeforeCreate)
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const quick = within(await screen.findByRole('dialog', { name: '快速连接' }))
  expect(quick.getByText('new-alias').closest('[role="row"]')).toHaveTextContent('（ops）')
})

test('资产请求自动续期后同步 Profile 图标状态并仅在悬停提示显示到期时间', async () => {
  const expiredState: BootstrapState = {
    ...bootstrapState,
    profiles: bootstrapState.profiles.map((item) => ({
      ...item,
      auth: { ...item.auth, expired: true, expiresAt: new Date(Date.now() - 60_000).toISOString() },
    })),
  }
  const refreshedAuth = {
    loggedIn: true,
    expired: false,
    refreshAvailable: true,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  }
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue(expiredState),
    getAuthStatus: vi.fn().mockResolvedValue(refreshedAuth),
  })
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await waitFor(() => expect(backend.getAuthStatus).toHaveBeenCalledWith('production'))
  const profileButton = screen.getByRole('button', { name: '打开 Profile，认证状态：production，已认证' })
  expect(profileButton).toHaveClass('profile-auth-button')
  expect(profileButton.querySelectorAll('svg')).toHaveLength(1)
  expect(profileButton.querySelector('.profile-status-icon .auth-indicator')).toBeInTheDocument()
  expect(profileButton).toHaveAttribute('title', expect.stringMatching(/Profile · production · 已认证 · \d+ 分钟后到期/))
  expect(screen.queryByRole('button', { name: /^认证状态：/ })).not.toBeInTheDocument()
  const actions = within(screen.getByRole('navigation', { name: '顶部快捷操作' })).getAllByRole('button')
  expect(actions).toHaveLength(5)
  expect(actions[1]).toHaveAccessibleName('打开标签管理')
  expect(screen.queryByText(/分钟后到期/)).not.toBeInTheDocument()
})

test('SSH 标题栏显示 Alias、原始资产名、ID 和状态灯，并按 OSC 7 启用路径复制', async () => {
  let stateHandler: (event: SessionState) => void = () => undefined
  let latencyHandler: (event: SessionLatency) => void = () => undefined
  const activeSession: SessionState = {
    id: 'live-1', status: 'active', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }
  const backend = makeBackend({
    startSSHSession: vi.fn().mockResolvedValue(activeSession),
    onSessionState: vi.fn((handler) => { stateHandler = handler; return () => undefined }),
    onSessionLatency: vi.fn((handler) => { latencyHandler = handler; return () => undefined }),
  })
  const user = userEvent.setup()
  const writeClipboard = vi.spyOn(navigator.clipboard, 'writeText')
  const readClipboard = vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('pwd')
  terminalState.inputs = []
  terminalState.pasted = []
  terminalState.selection = ''
  terminalState.selectionHandler = undefined
  terminalOscHandlers.clear()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  const disconnect = await screen.findByRole('button', { name: '断开 production-web SSH 连接' })
  const toolbar = disconnect.closest<HTMLElement>('.terminal-toolbar')!
  expect(Array.from(toolbar.querySelectorAll('.terminal-toolbar-name, .terminal-toolbar-meta')).map((item) => item.textContent)).toEqual([
    'production-web', 'prod-web-01', 'asset-1',
  ])
  expect(within(toolbar).getByRole('img', { name: '连接状态：已连接' })).toHaveClass('latency-pending')
  expect(within(toolbar).getByText('— ms')).toBeInTheDocument()
  expect(toolbar).not.toHaveTextContent('active')

  for (const [milliseconds, indicatorClass] of [[99, 'latency-good'], [100, 'latency-warning'], [200, 'latency-warning'], [201, 'latency-slow']] as const) {
    act(() => latencyHandler({ id: 'live-1', milliseconds, available: true }))
    expect(within(toolbar).getByRole('img', { name: '连接状态：已连接' })).toHaveClass(indicatorClass)
    expect(within(toolbar).getByText(`${milliseconds} ms`)).toBeInTheDocument()
  }

  const actions = toolbar.querySelector<HTMLElement>('.terminal-toolbar-actions')!
  const copySelection = within(actions).getByRole('button', { name: '复制选中文本' })
  const pasteClipboard = within(actions).getByRole('button', { name: '粘贴剪贴板文本' })
  const copyDirectory = within(actions).getByRole('button', { name: '复制当前工作目录' })
  const sftp = within(actions).getByRole('button', { name: '从 SSH 连接 SFTP' })
  const upload = within(actions).getByRole('button', { name: '上传文件（ZMODEM）' })
  const download = within(actions).getByRole('button', { name: '下载文件（ZMODEM）' })
  const reconnect = within(actions).getByRole('button', { name: '重新连接' })
  expect(within(actions).getAllByRole('button')).toEqual([copySelection, pasteClipboard, copyDirectory, sftp, upload, download, reconnect, disconnect])
  expect(reconnect).toBeEnabled()
  expect(sftp).toBeDisabled()
  expect(sftp).toHaveAttribute('title', '连接SFTP （当前不可用）')
  expect(sftp.previousElementSibling).toHaveClass('terminal-action-separator')
  expect(sftp.nextElementSibling).toBe(upload)
  expect(upload.nextElementSibling).toBe(download)
  expect(upload).toBeDisabled()
  expect(download).toBeDisabled()
  await user.click(sftp)
  expect(backend.startSFTPSession).not.toHaveBeenCalled()
  expect(copySelection.querySelector('.lucide-clipboard-copy')).toBeInTheDocument()
  expect(pasteClipboard.querySelector('.lucide-clipboard-paste')).toBeInTheDocument()
  expect(copyDirectory.querySelector('.lucide-folder-output')).toBeInTheDocument()
  expect(copySelection).toHaveAttribute('title', '复制选中文本 (Ctrl + Insert)')
  expect(pasteClipboard).toHaveAttribute('title', '粘贴剪贴板文本 (Shift + Insert)')
  expect(copySelection).toBeDisabled()
  await waitFor(() => expect(pasteClipboard).toBeEnabled())
  expect(copyDirectory).toBeDisabled()
  expect(copyDirectory).toHaveAttribute('title', '复制当前路径\n当前路径不可用')
  expect(download.nextElementSibling).toHaveClass('terminal-action-separator')
  expect(download.nextElementSibling?.nextElementSibling).toBe(reconnect)
  expect(reconnect.nextElementSibling).toBe(disconnect)

  terminalState.selection = 'selected output'
  act(() => terminalState.selectionHandler?.())
  expect(copySelection).toBeEnabled()
  await user.click(copySelection)
  expect(writeClipboard).toHaveBeenCalledWith('selected output')
  await user.click(pasteClipboard)
  expect(readClipboard).toHaveBeenCalled()
  expect(terminalState.inputs).toEqual(['pwd'])
  expect(terminalState.pasted).toEqual([])

  await act(async () => terminalOscHandlers.get(7)?.('file://prod-web-01/srv/releases/current%20build'))
  expect(copyDirectory).toBeEnabled()
  expect(copyDirectory).toHaveAttribute('title', '复制当前路径\n/srv/releases/current build')
  await user.click(copyDirectory)
  expect(writeClipboard).toHaveBeenCalledWith('/srv/releases/current build')

  act(() => stateHandler({ ...activeSession, status: 'closed' }))
  expect(copyDirectory).toBeDisabled()
  expect(reconnect).toBeDisabled()
  expect(pasteClipboard).toBeDisabled()
  expect(disconnect).toBeDisabled()
  expect(within(toolbar).getByRole('img', { name: '连接状态：未连接' })).toHaveClass('offline')
  expect(within(toolbar).queryByText('— ms')).not.toBeInTheDocument()
})

test('标题栏重连图标等待旧 SSH 关闭后在原 Tab 建立新连接，重复点击不重复连接', async () => {
  let finishClose!: () => void
  const active: SessionState = { id: 'live-1', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }
  const backend = makeBackend({
    startSSHSession: vi.fn().mockResolvedValueOnce(active).mockResolvedValue({ ...active, id: 'live-2', status: 'connecting' }),
    closeSSHSession: vi.fn(() => new Promise<void>(resolve => { finishClose = resolve })),
  })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  const reconnect = await screen.findByRole('button', { name: '重新连接' })
  expect(reconnect).toBeEnabled()
  expect(reconnect).toHaveAttribute('title', '重新连接')
  expect(reconnect.textContent).toBe('')
  expect(reconnect.querySelector('svg')).not.toBeNull()
  await userEvent.click(reconnect)
  await userEvent.click(reconnect)
  expect(backend.closeSSHSession).toHaveBeenCalledTimes(1)
  expect(backend.closeSSHSession).toHaveBeenCalledWith('live-1')
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  await act(async () => finishClose())
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledTimes(2))
  expect(backend.startSSHSession).toHaveBeenLastCalledWith({ profile: 'production', organization: 'org-1', target: 'production-web', account: 'account-1', columns: 120, rows: 34 })
  expect(screen.getAllByRole('tab', { name: /production-web/ })).toHaveLength(1)
  expect(reconnect).toBeDisabled()
  expect(screen.getByRole('button', { name: '断开 production-web SSH 连接' })).toBeDisabled()
})

test('SSH 关闭失败时重连不创建第二个连接并提示错误', async () => {
  const backend = makeBackend({
    startSSHSession: vi.fn().mockResolvedValue({ id: 'live-1', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }),
    closeSSHSession: vi.fn().mockRejectedValue(new Error('关闭失败')),
  })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await userEvent.click(await screen.findByRole('button', { name: '重新连接' }))
  expect(await screen.findByText('关闭失败')).toBeInTheDocument()
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: '重新连接' })).toBeEnabled()
})

test('标题栏断开按钮只断开活动 Session 并保留 SSH Tab', async () => {
  const activeSession: SessionState = {
    id: 'live-1', status: 'active', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }
  const backend = makeBackend({ startSSHSession: vi.fn().mockResolvedValue(activeSession) })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await user.click(await screen.findByRole('button', { name: '断开 production-web SSH 连接' }))

  await waitFor(() => expect(backend.closeSSHSession).toHaveBeenCalledWith('live-1'))
  expect(screen.getByRole('tab', { name: /production-web/ })).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: '关闭 SSH Tab' })).not.toBeInTheDocument()
})

test('连接不可用时标题栏显示红灯并禁用断开和路径复制', async () => {
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue({
      ...bootstrapState,
      workspace: {
        activeTabId: 'ssh-restored',
        tabs: [{
          id: 'ssh-restored', type: 'ssh', profile: 'production', organization: 'org-1',
          target: 'production-web', account: 'account-1', alias: 'production-web',
          assetId: 'asset-1', assetName: 'prod-web-01',
        }],
      },
    }),
  })
  render(<App backend={backend} />)

  const disconnect = await screen.findByRole('button', { name: '断开 production-web SSH 连接' })
  const toolbar = disconnect.closest<HTMLElement>('.terminal-toolbar')!
  const disconnectedIndicator = within(toolbar).getByRole('img', { name: '连接状态：未连接' })
  expect(disconnectedIndicator).toHaveClass('offline')
  expect(disconnectedIndicator.closest('.terminal-connection-metric')).toHaveClass('latency-hidden')
  expect(within(toolbar).queryByText(/ms$/)).not.toBeInTheDocument()
  expect(within(toolbar).getByRole('button', { name: '复制当前工作目录' })).toBeDisabled()
  expect(within(toolbar).getByRole('button', { name: '重新连接' })).toBeDisabled()
  expect(disconnect).toBeDisabled()
})

test('使用应用内确认框关闭活动 SSH Tab', async () => {
  const activeSession: SessionState = {
    id: 'live-1', status: 'active', title: 'production-web', profile: 'production',
    organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '',
  }
  const backend = makeBackend({ startSSHSession: vi.fn().mockResolvedValue(activeSession) })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await user.click(await screen.findByRole('button', { name: '关闭 production-web Tab' }))
  expect(await screen.findByRole('dialog', { name: '关闭 SSH Tab' })).toBeInTheDocument()
  expect(backend.closeSSHSession).not.toHaveBeenCalled()

  await user.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('dialog', { name: '关闭 SSH Tab' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '关闭 production-web Tab' }))
  await user.click(screen.getByRole('button', { name: '关闭 Tab' }))
  await waitFor(() => expect(backend.closeSSHSession).toHaveBeenCalledWith('live-1'))
})

test('浏览器登录弹窗说明支持原生回调和完整确认页 URL', async () => {
  const loggedOutState: BootstrapState = {
    ...bootstrapState,
    profiles: bootstrapState.profiles.map((item) => ({
      ...item,
      auth: { loggedIn: false, expired: false, refreshAvailable: false, expiresAt: '' },
    })),
  }
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue(loggedOutState),
    getAuthStatus: vi.fn().mockResolvedValue(loggedOutState.profiles[0].auth),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: 'Profile' })
  const profileButton = screen.getByRole('button', { name: '打开 Profile，认证状态：production，需要登录' })
  expect(profileButton).toHaveClass('profile-auth-button')
  expect(profileButton.querySelectorAll('svg')).toHaveLength(1)
  expect(profileButton.querySelector('.profile-status-icon .auth-indicator')).toHaveClass('offline')
  expect(screen.queryByRole('button', { name: /^认证状态：/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '登录' }))

  const dialog = await screen.findByRole('dialog', { name: '完成浏览器登录' })
  expect(dialog).toHaveTextContent('jms:// 回调链接')
  expect(dialog).toHaveTextContent('浏览器地址栏中的完整确认页 URL')
  expect(within(dialog).getByLabelText('回调链接或确认页 URL')).toHaveAttribute(
    'placeholder',
    expect.stringContaining('https://'),
  )
})

test('GUI 认证错误引导到 Profile 页面而不是 CLI', async () => {
  const backend = makeBackend({
    listOrganizations: vi.fn().mockRejectedValue(new Error('login required for profile "production"; run jumpctl auth login')),
  })

  render(<App backend={backend} />)

  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('当前 Profile 需要登录，请在 Profile 页面完成认证。')
  expect(alert).not.toHaveTextContent('jumpctl')
})

test('Profile 顶部启用按钮切换使用状态，卡片不展示 Organization', async () => {
  const state = { ...bootstrapState, profiles: [...bootstrapState.profiles, { ...bootstrapState.profiles[0], name: 'staging', url: 'https://staging.example.test' }] }
  const backend = makeBackend({
    bootstrap: vi.fn().mockResolvedValue(state),
    listOrganizations: vi.fn(async (profile) => [{ id: 'org-1', name: profile === 'production' ? '研发中心' : '测试中心' }]),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  const production = screen.getByRole('heading', { name: 'production' }).closest('article')!
  const staging = screen.getByRole('heading', { name: 'staging' }).closest('article')!
  expect(within(production).getByText('使用中')).toBeInTheDocument()
  expect(within(production).queryByText('Organization')).not.toBeInTheDocument()
  expect(within(staging).queryByText('Organization')).not.toBeInTheDocument()
  expect(within(staging).queryByText('org-1')).not.toBeInTheDocument()
  const enable = within(staging).getByRole('button', { name: '启用' })
  expect(enable.closest('.profile-card-top')).not.toBeNull()
  expect(staging.querySelector('.profile-card-actions')).not.toContainElement(enable)
  await user.click(enable)
  expect(backend.useProfile).toHaveBeenCalledWith('staging')
  expect(await within(staging).findByText('使用中')).toBeInTheDocument()
  expect(within(production).queryByText('Organization')).not.toBeInTheDocument()
  await user.click(within(production).getByRole('button', { name: '启用' }))
  expect(await within(production).findByText('使用中')).toBeInTheDocument()
  expect(within(staging).queryByText('Organization')).not.toBeInTheDocument()
})

test('资产页切换组织后持久化，重新启动按上次选择加载资产', async () => {
  let savedState = structuredClone(bootstrapState)
  const backend = makeBackend({
    bootstrap: vi.fn(async () => structuredClone(savedState)),
    listOrganizations: vi.fn().mockResolvedValue([{ id: 'org-1', name: '研发中心' }, { id: 'org-2', name: '测试中心' }]),
    setOrganization: vi.fn(async (profile, organization) => {
      savedState = { ...savedState, currentOrganization: organization, profiles: savedState.profiles.map(item => item.name === profile ? { ...item, organization } : item) }
    }),
  })
  const user = userEvent.setup()
  const first = render(<App backend={backend} />)
  await user.click(await screen.findByRole('button', { name: '当前 Organization：研发中心' }))
  await user.click(screen.getByRole('option', { name: /测试中心/ }))
  await waitFor(() => expect(backend.setOrganization).toHaveBeenCalledWith('production', 'org-2'))
  await waitFor(() => expect(backend.listAssets).toHaveBeenLastCalledWith(expect.objectContaining({ profile: 'production', organization: 'org-2' })))
  first.unmount()
  vi.mocked(backend.listAssets).mockClear()
  render(<App backend={backend} />)
  expect(await screen.findByRole('button', { name: '当前 Organization：测试中心' })).toBeInTheDocument()
  await waitFor(() => expect(backend.listAssets).toHaveBeenCalledWith(expect.objectContaining({ profile: 'production', organization: 'org-2' })))
  expect(vi.mocked(backend.listAssets).mock.calls.every(([request]) => request.organization === 'org-2')).toBe(true)
})

test('新建并登录 Profile 后保持原来的当前 Profile', async () => {
  const addedProfile = {
    name: 'staging',
    url: 'https://staging.example.test',
    organization: '',
    aliasCount: 0,
    auth: { loggedIn: true, expired: false, refreshAvailable: true, expiresAt: '' },
  }
  const addedState: BootstrapState = {
    ...bootstrapState,
    currentProfile: 'production',
    profiles: [...bootstrapState.profiles, addedProfile],
  }
  const backend = makeBackend({
    bootstrap: vi.fn()
      .mockResolvedValueOnce(bootstrapState)
      .mockResolvedValue(addedState),
    startLogin: vi.fn().mockResolvedValue({ id: 'login-staging', profile: 'staging', expiresAt: '2026-08-29T12:00:00Z' }),
    completeLogin: vi.fn().mockResolvedValue(addedProfile.auth),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  await user.click(screen.getByRole('button', { name: '添加 Profile' }))
  const addDialog = await screen.findByRole('dialog', { name: '添加 Profile' })
  await user.type(within(addDialog).getByLabelText('名称'), 'staging')
  await user.type(within(addDialog).getByLabelText('JumpServer URL'), 'https://staging.example.test')
  await user.click(within(addDialog).getByRole('button', { name: '添加并登录' }))

  await waitFor(() => expect(backend.addProfile).toHaveBeenCalledWith('staging', 'https://staging.example.test'))
  expect(backend.useProfile).not.toHaveBeenCalled()
  const loginDialog = await screen.findByRole('dialog', { name: '完成浏览器登录' })
  await user.type(within(loginDialog).getByLabelText('回调链接或确认页 URL'), 'jms://auth/callback?code=test&state=test')
  await user.click(within(loginDialog).getByRole('button', { name: '完成登录' }))

  const productionCard = (await screen.findByRole('heading', { name: 'production' })).closest('article')!
  const stagingCard = screen.getByRole('heading', { name: 'staging' }).closest('article')!
  expect(within(productionCard).getByText('使用中')).toBeInTheDocument()
  expect(within(stagingCard).getByRole('button', { name: '启用' })).toBeInTheDocument()
})

test('重复的 Profile 名称错误显示在创建弹窗内', async () => {
  const backend = makeBackend({
    addProfile: vi.fn().mockRejectedValue(new Error('Profile production 已存在')),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  await user.click(screen.getByRole('button', { name: '添加 Profile' }))
  const dialog = await screen.findByRole('dialog', { name: '添加 Profile' })
  await user.type(within(dialog).getByLabelText('名称'), 'production')
  await user.type(within(dialog).getByLabelText('JumpServer URL'), 'https://duplicate.example.test')
  await user.click(within(dialog).getByRole('button', { name: '添加并登录' }))

  const alert = await within(dialog).findByRole('alert')
  expect(alert).toHaveTextContent('Profile production 已存在')
  expect(screen.getAllByRole('alert')).toEqual([alert])
  expect(within(dialog).getByLabelText('名称')).toHaveValue('production')
  expect(within(dialog).getByLabelText('JumpServer URL')).toHaveValue('https://duplicate.example.test')
  expect(backend.startLogin).not.toHaveBeenCalled()
})

test('编辑 Profile URL 后保留 Profile，并要求重新登录', async () => {
  const updatedProfile = {
    ...bootstrapState.profiles[0],
    url: 'https://new-jump.example.test',
    auth: { loggedIn: false, expired: false, refreshAvailable: false, expiresAt: '' },
  }
  const backend = makeBackend({
    bootstrap: vi.fn()
      .mockResolvedValueOnce(bootstrapState)
      .mockResolvedValue({ ...bootstrapState, profiles: [updatedProfile] }),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  const card = screen.getByRole('heading', { name: 'production' }).closest('article')!
  await user.click(within(card).getByRole('button', { name: '编辑 production Profile' }))

  const dialog = await screen.findByRole('dialog', { name: '编辑 Profile' })
  expect(within(dialog).getByLabelText('名称')).toBeDisabled()
  expect(within(dialog).getByLabelText('名称')).toHaveValue('production')
  expect(dialog).toHaveTextContent('Organization 和 Alias')
  expect(dialog).toHaveTextContent('需要重新登录')
  const url = within(dialog).getByLabelText('JumpServer URL')
  expect(url).toHaveValue('https://jump.example.test')
  await user.clear(url)
  await user.type(url, 'https://new-jump.example.test')
  await user.click(within(dialog).getByRole('button', { name: '保存' }))

  await waitFor(() => expect(backend.updateProfileURL).toHaveBeenCalledWith('production', 'https://new-jump.example.test'))
  expect(await screen.findByText('https://new-jump.example.test')).toBeInTheDocument()
  expect(within(card).queryByText('研发中心')).not.toBeInTheDocument()
  expect(within(card).getByText('需要登录')).toBeInTheDocument()
  expect(backend.startLogin).not.toHaveBeenCalled()
  expect(screen.getByRole('status')).toHaveTextContent('production 地址已更新，旧认证已清除，请重新登录。')
})

test('退出 Profile 登录前要求确认', async () => {
  const loggedOutProfile = {
    ...bootstrapState.profiles[0],
    auth: { loggedIn: false, expired: false, refreshAvailable: false, expiresAt: '' },
  }
  const backend = makeBackend({
    bootstrap: vi.fn()
      .mockResolvedValueOnce(bootstrapState)
      .mockResolvedValue({ ...bootstrapState, profiles: [loggedOutProfile] }),
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  const card = screen.getByRole('heading', { name: 'production' }).closest('article')!
  await user.click(within(card).getByRole('button', { name: '退出' }))

  const dialog = await screen.findByRole('dialog', { name: '退出登录' })
  expect(dialog).toHaveTextContent('OAuth 登录状态')
  expect(dialog).toHaveTextContent('现有 SSH 会话不会断开')
  expect(backend.logout).not.toHaveBeenCalled()
  await user.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('dialog', { name: '退出登录' })).not.toBeInTheDocument()
  expect(backend.logout).not.toHaveBeenCalled()

  await user.click(within(card).getByRole('button', { name: '退出' }))
  await user.click(within(await screen.findByRole('dialog', { name: '退出登录' })).getByRole('button', { name: '确认退出 production' }))
  await waitFor(() => expect(backend.logout).toHaveBeenCalledWith('production'))
  expect(screen.queryByRole('dialog', { name: '退出登录' })).not.toBeInTheDocument()
  expect(within(card).getByText('需要登录')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('production 已退出登录')
})

test('Profile 卡片展示 Server URL，并在警告确认后删除全部本地内容', async () => {
  const testProfile = {
    name: 'temporary',
    url: 'https://temporary.example.test',
    organization: 'org-test',
    aliasCount: 3,
    auth: { loggedIn: true, expired: false, refreshAvailable: true, expiresAt: '' },
  }
  const initialState: BootstrapState = {
    ...bootstrapState,
    profiles: [...bootstrapState.profiles, testProfile],
    workspace: {
      activeTabId: 'system:assets',
      tabs: [
        { id: 'system:assets', type: 'assets' },
        { id: 'ssh-temporary', type: 'ssh', profile: 'temporary', organization: 'org-test', target: 'asset-test', account: 'root', assetId: 'asset-test', assetName: 'temporary-shell' },
      ],
    },
  }
  const deletedState: BootstrapState = {
    ...bootstrapState,
    profiles: bootstrapState.profiles,
  }
  const backend = makeBackend({
    bootstrap: vi.fn()
      .mockResolvedValueOnce(initialState)
      .mockResolvedValue(deletedState),
  })
  const user = userEvent.setup()
  const writeClipboard = vi.spyOn(navigator.clipboard, 'writeText')
  render(<App backend={backend} />)

  await screen.findByRole('heading', { name: '资产' })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  const card = screen.getByRole('heading', { name: 'temporary' }).closest('article')!
  expect(within(card).getByText('Server URL')).toBeInTheDocument()
  expect(within(card).getByText('https://temporary.example.test')).toBeInTheDocument()
  expect(within(card).queryByText('Alias')).not.toBeInTheDocument()
  await user.click(within(card).getByRole('button', { name: '复制 temporary Server URL' }))
  expect(writeClipboard).toHaveBeenCalledWith('https://temporary.example.test')

  await user.click(within(card).getByRole('button', { name: '删除 temporary Profile' }))
  const dialog = await screen.findByRole('dialog', { name: '删除 Profile' })
  expect(dialog).toHaveTextContent('Organization、全部 Alias 和本地 OAuth 凭据')
  expect(dialog).toHaveTextContent('活动 SSH 会话')
  expect(backend.deleteProfile).not.toHaveBeenCalled()

  await user.click(within(dialog).getByRole('button', { name: '删除 temporary Profile' }))
  await waitFor(() => expect(backend.deleteProfile).toHaveBeenCalledWith('temporary'))
  expect(screen.queryByRole('heading', { name: 'temporary' })).not.toBeInTheDocument()
  expect(screen.queryByRole('tab', { name: /temporary-shell/ })).not.toBeInTheDocument()
})

test('删除 Profile 时由后端统一关闭活动 Session，前端不重复关闭', async () => {
  const deletedState: BootstrapState = { ...bootstrapState, profiles: [] }
  const closeSSHSession = vi.fn().mockRejectedValue(new Error('session already closed'))
  const backend = makeBackend({
    bootstrap: vi.fn()
      .mockResolvedValueOnce(bootstrapState)
      .mockResolvedValue(deletedState),
    closeSSHSession,
  })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })

  await user.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await screen.findByRole('tab', { name: /production-web/ })
  await user.click(screen.getByRole('button', { name: /^打开 Profile/ }))
  const card = screen.getByRole('heading', { name: 'production' }).closest('article')!
  await user.click(within(card).getByRole('button', { name: '删除 production Profile' }))
  await user.click(within(await screen.findByRole('dialog', { name: '删除 Profile' })).getByRole('button', { name: '删除 production Profile' }))

  await waitFor(() => expect(backend.deleteProfile).toHaveBeenCalledWith('production'))
  await waitFor(() => expect(screen.queryByRole('tab', { name: /production-web/ })).not.toBeInTheDocument())
  expect(closeSSHSession).not.toHaveBeenCalled()
})

test('资产详情按授权协议显示连接入口，不把 SSH 当作默认协议', async () => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }) })
  render(<App backend={backend} />)
  await screen.findByText('SFTP : 22')
  expect(screen.queryByRole('button', { name: '连接 prod-web-01' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '使用 SFTP 连接 prod-web-01' })).toBeInTheDocument()
})

test('从资产选择账号后建立独立 SFTP Tab，Tab 名称不附加协议', async () => {
  const backend = makeBackend({
    getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }),
    startSFTPSession: vi.fn().mockResolvedValue({ id: 'sftp-1', status: 'active', title: 'prod-web-01', profile: 'production', organization: 'org-1', asset: 'asset-1', assetId: 'asset-1', assetName: 'prod-web-01', target: 'asset-1', account: 'account-2', directory: '/home/ops', error: '' }),
    readSFTPDirectory: vi.fn().mockResolvedValue({ path: '/home/ops', entries: [] }),
  } as Partial<Backend>)
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 SFTP 连接 prod-web-01' }))
  await userEvent.click(await screen.findByRole('button', { name: /ops/ }))
  expect(await screen.findByRole('tab', { name: 'prod-web-01' })).toBeInTheDocument()
  expect(await screen.findByRole('textbox', { name: '远程路径' })).toHaveValue('/home/ops')
  expect(backend.startSFTPSession).toHaveBeenCalledWith({ profile: 'production', organization: 'org-1', target: 'asset-1', account: 'account-2', directory: '' })
})

test.each(['ssh', 'sftp'] as const)('资产行在更多按钮前直接提供连接入口，并用所选账号建立 %s 连接', async (protocol) => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  const row = within(await screen.findByTestId('asset-row-asset-1'))
  const ssh = await row.findByRole('button', { name: 'prod-web-01：连接 SSH' })
  const sftp = row.getByRole('button', { name: 'prod-web-01：连接 SFTP' })
  const more = row.getByRole('button', { name: 'prod-web-01 更多操作' })
  expect(Array.from(more.parentElement!.querySelectorAll(':scope > button'))).toEqual([ssh, sftp, more])
  await user.click(more)
  const menu = screen.getByRole('menu')
  expect(within(menu).queryByRole('menuitem', { name: /连接/ })).not.toBeInTheDocument()
  expect(within(menu).getByRole('menuitem', { name: '创建 Alias' })).toBeInTheDocument()
  expect(within(menu).getByRole('menuitem', { name: '复制地址' })).toBeInTheDocument()
  expect(within(menu).getByRole('menuitem', { name: '复制 Asset ID' })).toBeInTheDocument()
  await user.click(protocol === 'ssh' ? ssh : sftp)
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  const dialog = await screen.findByRole('dialog', { name: '选择连接账号' })
  await user.click(within(dialog).getByRole('button', { name: /ops/ }))
  await waitFor(() => expect(protocol === 'ssh' ? backend.startSSHSession : backend.startSFTPSession).toHaveBeenCalledWith(expect.objectContaining({ target: 'asset-1', account: 'account-2' })))
})

test('资产行与别名只展示各自授权的连接协议，菜单保留其他操作', async () => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }) })
  render(<App backend={backend} />)
  await screen.findByText('SFTP : 22')
  expect(screen.queryByRole('button', { name: '使用 production-web 连接' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '使用 production-web 连接 SFTP' })).toBeInTheDocument()
  const row = within(screen.getByTestId('asset-row-asset-1'))
  expect(row.queryByRole('button', { name: 'prod-web-01：连接 SSH' })).not.toBeInTheDocument()
  expect(row.getByRole('button', { name: 'prod-web-01：连接 SFTP' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'prod-web-01 更多操作' }))
  expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: /连接/ })).not.toBeInTheDocument()
})

test('SSH 发起 SFTP 固定原会话身份并只读取一次工作目录', async () => {
  const backend = makeBackend({
    getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }),
    startSSHSession: vi.fn().mockResolvedValue({ id: 'live-ssh', status: 'active', profile: 'production', organization: 'org-1', asset: 'asset-1', assetId: 'asset-1', assetName: 'prod-web-01', account: 'account-1', error: '' }),
    startSFTPSession: vi.fn().mockResolvedValue({ id: 'live-sftp', status: 'active', profile: 'production', organization: 'org-1', asset: 'asset-1', assetId: 'asset-1', assetName: 'prod-web-01', account: 'account-1', directory: '/srv/site', error: '' }),
    readSFTPDirectory: vi.fn().mockResolvedValue({ path: '/srv/site', entries: [] }),
  })
  terminalOscHandlers.clear()
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接' }))
  await waitFor(() => expect(terminalOscHandlers.has(7)).toBe(true))
  await act(async () => terminalOscHandlers.get(7)?.('file://prod-web-01/srv/site'))
  const connect = screen.getByRole('button', { name: '从 SSH 连接 SFTP' })
  expect(connect).toBeEnabled()
  expect(connect).toHaveAttribute('title', '连接SFTP')
  expect(connect.previousElementSibling).toHaveClass('terminal-action-separator')
  expect(connect.nextElementSibling).toBe(screen.getByRole('button', { name: '上传文件（ZMODEM）' }))
  await userEvent.click(connect)
  expect(await screen.findByRole('textbox', { name: '远程路径' })).toHaveValue('/srv/site')
  expect(backend.startSFTPSession).toHaveBeenCalledWith({ profile: 'production', organization: 'org-1', target: 'asset-1', account: 'account-1', directory: '/srv/site', sourceSSHSessionId: 'live-ssh' })
})

test('有传输的 SFTP Tab 关闭需要确认，取消保留 Tab 和传输', async () => {
  const backend = makeBackend({
    getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }),
    listSFTPTransfers: vi.fn().mockResolvedValue([{ id: 'transfer-1', batchId: 'batch-1', sessionId: 'sftp-1', direction: 'upload', name: 'site', source: 'C:\\site', destination: '/home/deploy/site', status: 'running', transferred: 0, total: 4096, error: '' }]),
  })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接 SFTP' }))
  await screen.findByRole('region', { name: '传输队列' })
  await userEvent.click(screen.getByRole('button', { name: '关闭 production-web Tab' }))
  expect(screen.getByRole('dialog', { name: '停止传输并关闭？' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.getByRole('tab', { name: 'production-web' })).toBeInTheDocument()
  expect(backend.closeSFTPSession).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: '关闭 production-web Tab' }))
  await userEvent.click(await screen.findByRole('button', { name: '停止并关闭' }))
  await waitFor(() => expect(screen.queryByRole('tab', { name: 'production-web' })).not.toBeInTheDocument())
  expect(backend.closeSFTPSession).toHaveBeenCalledWith('sftp-1')
  expect(backend.closeSSHSession).not.toHaveBeenCalled()
})

test('SFTP 异步状态可先于 Start 返回，断开后保留 Tab 并用解析后的资产账号重连', async () => {
  let emit: (event: any) => void = () => undefined
  let resolveStart: (value: any) => void = () => undefined
  const connected = { id: 'sftp-canonical', status: 'active', profile: 'production', organization: 'org-1', asset: 'asset-resolved', assetId: 'asset-resolved', assetName: 'resolved-server', account: 'canonical-account', directory: '/home/canonical', error: '' }
  const backend = makeBackend({
    getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }),
    onSFTPState: vi.fn((handler) => { emit = handler; return () => undefined }),
    startSFTPSession: vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveStart = resolve })).mockResolvedValue(connected),
    readSFTPDirectory: vi.fn().mockResolvedValue({ path: '/home/canonical', entries: [] }),
  })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接 SFTP' }))
  await act(async () => { emit(connected); resolveStart({ ...connected, status: 'connecting', directory: '' }) })
  await waitFor(() => expect(screen.getByRole('textbox', { name: '远程路径' })).toHaveValue('/home/canonical'))
  await act(async () => emit({ ...connected, status: 'closed' }))
  expect(screen.getByRole('tab', { name: 'production-web' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: '重新连接' }))
  expect(backend.startSFTPSession).toHaveBeenLastCalledWith({ profile: 'production', organization: 'org-1', target: 'asset-resolved', account: 'canonical-account', directory: '' })
})

test('SFTP 连接中重复点击复用待连接 Tab，关闭后回收迟到会话', async () => {
  let finish: (value: any) => void = () => undefined
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }), startSFTPSession: vi.fn(() => new Promise<any>((resolve) => { finish = resolve })) })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接 SFTP' }))
  await userEvent.click(screen.getByRole('tab', { name: '资产' }))
  await userEvent.click(screen.getByRole('button', { name: '使用 production-web 连接 SFTP' }))
  expect(screen.getAllByRole('tab', { name: 'production-web' })).toHaveLength(1)
  expect(backend.startSFTPSession).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByRole('button', { name: '关闭 production-web Tab' }))
  await act(async () => finish({ id: 'late-sftp', status: 'active', profile: 'production', organization: 'org-1', assetId: 'asset-1', assetName: 'prod-web-01', account: 'account-1', directory: '/home/deploy', error: '' }))
  expect(backend.closeSFTPSession).toHaveBeenCalledWith('late-sftp')
  expect(screen.queryByRole('tab', { name: 'production-web' })).not.toBeInTheDocument()
})

test('原生退出请求提示停止传输，用户确认后才授权退出', async () => {
  let requestQuit = () => undefined
  const backend = makeBackend({ onQuitRequested: vi.fn((handler) => { requestQuit = handler; return () => undefined }) })
  render(<App backend={backend} />)
  await screen.findByRole('heading', { name: '资产' })
  act(() => requestQuit())
  expect(screen.getByRole('dialog', { name: '停止传输并退出？' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(backend.confirmQuit).not.toHaveBeenCalled()
  act(() => requestQuit())
  await userEvent.click(screen.getByRole('button', { name: '停止并退出' }))
  expect(backend.confirmQuit).toHaveBeenCalledTimes(1)
})

test('可见的未选中资产也加载协议，快速连接保留仅支持 SFTP 的资产', async () => {
  const second = { ...assetPage.results[0], id: 'asset-2', name: 'files-only', aliases: [{ name: 'files', asset: 'asset-2', account: 'account-1', organization: 'org-1' }] }
  const backend = makeBackend({ listAssets: vi.fn().mockResolvedValue({ ...assetPage, count: 2, results: [assetPage.results[0], second] }), getAsset: vi.fn(async ({ asset }) => asset === 'asset-2' ? { ...second, accounts: assetDetail.accounts, protocols: [{ name: 'sftp', port: 22 }] } : assetDetail) })
  render(<App backend={backend} />)
  expect(await screen.findByRole('button', { name: '使用 files 连接 SFTP' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '使用 files 连接' })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  expect(dialog.getByRole('button', { name: 'files：连接 SSH' })).toBeDisabled()
  await userEvent.type(dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签'), 'files')
  await userEvent.keyboard('{Enter}')
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await userEvent.click(dialog.getByRole('button', { name: 'files：连接 SFTP' }))
  await waitFor(() => expect(backend.startSFTPSession).toHaveBeenCalledTimes(1))
  expect(backend.startSSHSession).not.toHaveBeenCalled()
})

test('Alias 首次连接保留所属 Organization，后续重连使用服务端解析后的身份', async () => {
  let emit: (event: any) => void = () => undefined
  const state = { id: 'alias-sftp', status: 'active', profile: 'production', organization: 'org-resolved', asset: 'asset-1', assetId: 'asset-1', assetName: 'prod-web-01', account: 'account-1', directory: '/home/deploy', error: '' }
  const backend = makeBackend({ bootstrap: vi.fn().mockResolvedValue({ ...bootstrapState, currentOrganization: 'all' }), getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }), startSFTPSession: vi.fn().mockResolvedValue(state), onSFTPState: vi.fn((handler) => { emit = handler; return () => undefined }) })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接 SFTP' }))
  expect(backend.startSFTPSession).toHaveBeenLastCalledWith({ profile: 'production', organization: 'org-1', target: 'production-web', account: 'account-1', directory: '' })
  await act(async () => emit({ ...state, status: 'closed' }))
  await userEvent.click(screen.getByRole('button', { name: '重新连接' }))
  expect(backend.startSFTPSession).toHaveBeenLastCalledWith({ profile: 'production', organization: 'org-resolved', target: 'asset-1', account: 'account-1', directory: '' })
})

test('已知 SFTP 权限拒绝禁用对应操作和拖入，未知权限允许尝试', async () => {
  let emit: (event: any) => void = () => undefined
  const onDrop = vi.fn()
  window.runtime = { EventsOnMultiple: vi.fn(() => () => undefined), OnFileDrop: onDrop, OnFileDropOff: vi.fn() }
  const state = { id: 'permission-sftp', status: 'active', profile: 'production', organization: 'org-1', asset: 'asset-1', assetId: 'asset-1', assetName: 'prod-web-01', account: 'account-1', directory: '/home/deploy', error: '', permissions: { upload: false, download: false, delete: false } }
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'sftp', port: 22 }] }), startSFTPSession: vi.fn().mockResolvedValue(state), onSFTPState: vi.fn((handler) => { emit = handler; return () => undefined }), readSFTPDirectory: vi.fn().mockResolvedValue({ path: '/home/deploy', entries: [{ name: 'test.txt', path: '/home/deploy/test.txt', type: 'file', size: 5, modifiedAt: '2026-09-01T01:00:00Z', permissions: '-rw-r--r--' }] }) })
  render(<App backend={backend} />)
  await userEvent.click(await screen.findByRole('button', { name: '使用 production-web 连接 SFTP' }))
  await userEvent.click(await screen.findByRole('checkbox', { name: '选择 test.txt' }))
  for (const name of ['上传文件', '上传文件夹', '新建文件夹', '重命名', '下载', '删除']) expect(screen.getByRole('button', { name })).toBeDisabled()
  expect(onDrop).not.toHaveBeenCalled()
  await act(async () => emit({ ...state, permissions: undefined }))
  for (const name of ['上传文件', '上传文件夹', '新建文件夹', '重命名', '下载', '删除']) expect(screen.getByRole('button', { name })).toBeEnabled()
  expect(onDrop).toHaveBeenCalled()
  delete window.runtime
})

test.each(['{Enter}', '{Shift>}{Enter}{/Shift}'])('快速连接唯一结果在搜索框用 %s 连接对应协议', async (keys) => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  const input = dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
  expect(input).toHaveFocus()
  await user.type(input, 'production-web')
  expect(dialog.getAllByRole('row')).toHaveLength(1)
  expect(dialog.getByText('（deploy）')).toBeInTheDocument()
  expect(dialog.queryByText(/account-1/)).not.toBeInTheDocument()
  await user.keyboard(keys)
  const sftp = keys.includes('Shift')
  await waitFor(() => expect(sftp ? backend.startSFTPSession : backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({ target: 'production-web', account: 'account-1' })))
  expect(sftp ? backend.startSSHSession : backend.startSFTPSession).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument())
})

test('快速连接上下选择后继续用键盘选择账号，账号弹窗不被遮挡', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  const input = dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}')
  expect(input).toHaveFocus()
  expect(dialog.getAllByRole('row')[1]).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{Enter}')
  const accounts = await screen.findByRole('dialog', { name: '选择连接账号' })
  expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument()
  expect(within(accounts).getByRole('button', { name: /deploy/ })).toHaveFocus()
  await user.keyboard('{ArrowDown}{Enter}')
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({ target: 'web-any', account: 'account-2' })))
})

test('快速连接过滤重置选中项，无结果和输入法确认不会连接，Esc 关闭', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  const input = dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
  await user.keyboard('{ArrowDown}{ArrowDown}')
  await user.type(input, 'missing')
  await user.keyboard('{Enter}{Shift>}{Enter}{/Shift}')
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await user.clear(input)
  expect(dialog.getAllByRole('row')[0]).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument()
})

test.each(['主体', 'SSH', 'SFTP'])('快速连接点击 %s 只发起对应连接', async (action) => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  await user.click(action === '主体' ? await dialog.findByText('production-web') : await dialog.findByRole('button', { name: `production-web：连接 ${action}` }))
  await waitFor(() => expect(action === 'SFTP' ? backend.startSFTPSession : backend.startSSHSession).toHaveBeenCalledTimes(1))
  expect(action === 'SFTP' ? backend.startSSHSession : backend.startSFTPSession).not.toHaveBeenCalled()
})

test('快速连接绑定账号失效时不显示 ID，也不改用其他账号', async () => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, accounts: [assetDetail.accounts[1]] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  await user.type(dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签'), 'production-web')
  expect(dialog.getByText('绑定账号不可用')).toBeInTheDocument()
  expect(dialog.queryByText(/account-1/)).not.toBeInTheDocument()
  expect(dialog.getByRole('button', { name: 'production-web：连接 SSH' })).toBeDisabled()
  await user.keyboard('{Enter}')
  expect(backend.startSSHSession).not.toHaveBeenCalled()
})

test('快速连接在准备连接期间忽略重复回车和按钮点击', async () => {
  let finish!: (state: SessionState) => void
  const backend = makeBackend({ startSSHSession: vi.fn(() => new Promise<SessionState>((resolve) => { finish = resolve })) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  await user.keyboard('{Enter}{Enter}{Enter}')
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  expect(dialog.getByRole('button', { name: 'production-web：连接 SSH' })).toBeDisabled()
  await user.click(dialog.getByText('production-web'))
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  await act(async () => finish({ id: 'pending-quick', status: 'active', title: 'production-web', profile: 'production', organization: 'org-1', asset: 'asset-1', account: 'account-1', error: '' }))
  expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument()
})

test('快速连接用账号用户名解析别名绑定，仅显示括号内的登录账号', async () => {
  const asset = { ...assetPage.results[0], aliases: [{ ...assetPage.results[0].aliases[0], account: 'deploy' }] }
  const backend = makeBackend({ listAssets: vi.fn().mockResolvedValue({ ...assetPage, results: [asset] }), getAsset: vi.fn().mockResolvedValue({ ...assetDetail, ...asset, accounts: [{ ...assetDetail.accounts[0], name: '部署账号' }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  await user.type(dialog.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签'), 'production-web')
  expect(dialog.getByText('（deploy）')).toBeInTheDocument()
  expect(dialog.queryByText(/部署账号/)).not.toBeInTheDocument()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({ target: 'production-web', account: 'deploy' })))
})

test('快速连接从唯一资产用键盘选择 SFTP 账号，取消后返回原搜索', async () => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  await user.type(screen.getByPlaceholderText('名称、地址、Asset ID、Alias 或标签'), 'web-any')
  await user.keyboard('{Shift>}{Enter}{/Shift}')
  await screen.findByRole('dialog', { name: '选择连接账号' })
  await user.keyboard('{Escape}')
  const input = await screen.findByPlaceholderText('名称、地址、Asset ID、Alias 或标签')
  expect(input).toHaveValue('web-any')
  expect(input).toHaveFocus()
  await user.keyboard('{Shift>}{Enter}{/Shift}')
  await screen.findByRole('dialog', { name: '选择连接账号' })
  await user.keyboard('{ArrowDown}{Enter}')
  await waitFor(() => expect(backend.startSFTPSession).toHaveBeenCalledWith(expect.objectContaining({ target: 'web-any', account: 'account-2' })))
  expect(backend.startSSHSession).not.toHaveBeenCalled()
})

test('快速连接关闭按钮获得焦点后仍可用 Esc 关闭', async () => {
  const user = userEvent.setup()
  render(<App backend={makeBackend()} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  within(screen.getByRole('dialog', { name: '快速连接' })).getByRole('button', { name: '关闭' }).focus()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument()
})

test.each(['空白处', 'SFTP 按钮', '关闭按钮'])('快速连接焦点位于%s时上下键仍选择结果，Enter 使用选中目标连接 SSH', async (focus) => {
  const asset = { ...assetPage.results[0], aliases: assetPage.results[0].aliases.map((alias, index) => ({ ...alias, account: `account-${index + 1}` })) }
  const backend = makeBackend({ listAssets: vi.fn().mockResolvedValue({ ...assetPage, results: [asset] }), getAsset: vi.fn().mockResolvedValue({ ...assetDetail, ...asset, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  const dialog = within(screen.getByRole('dialog', { name: '快速连接' }))
  if (focus === '空白处') await user.click(dialog.getByRole('heading'))
  else act(() => dialog.getByRole('button', { name: focus === 'SFTP 按钮' ? 'production-web：连接 SFTP' : '关闭' }).focus())
  expect(dialog.getByRole('combobox')).not.toHaveFocus()
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}')
  expect(dialog.getAllByRole('row')[1]).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(backend.startSSHSession).toHaveBeenCalledWith(expect.objectContaining({ target: 'web-any', account: 'account-2' })))
  expect(backend.startSSHSession).toHaveBeenCalledTimes(1)
  expect(backend.startSFTPSession).not.toHaveBeenCalled()
})

test('快速连接失焦后 Shift+Enter 仍连接 SFTP，关闭后释放键盘事件', async () => {
  const backend = makeBackend({ getAsset: vi.fn().mockResolvedValue({ ...assetDetail, protocols: [{ name: 'ssh', port: 22 }, { name: 'sftp', port: 22 }] }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  await user.click(within(screen.getByRole('dialog', { name: '快速连接' })).getByRole('heading'))
  await user.keyboard('{Shift>}{Enter}{/Shift}')
  await waitFor(() => expect(backend.startSFTPSession).toHaveBeenCalledTimes(1))
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument())
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
  fireEvent(document.body, event)
  expect(event.defaultPrevented).toBe(false)
})

test('快速连接失焦后仍拦截上下键默认滚动，忽略输入法确认并支持 Esc', async () => {
  const backend = makeBackend()
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  await user.click(within(screen.getByRole('dialog', { name: '快速连接' })).getByRole('heading'))
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
  fireEvent(document.body, event)
  expect(event.defaultPrevented).toBe(true)
  fireEvent.keyDown(document.body, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(document.body, { key: 'Enter', keyCode: 229 })
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: '快速连接' })).not.toBeInTheDocument()
})

test('快速连接被其他弹窗覆盖时不截获其键盘操作，返回后恢复快捷键', async () => {
  let requestQuit = () => undefined
  const backend = makeBackend({ onQuitRequested: vi.fn((handler) => { requestQuit = handler; return () => undefined }) })
  const user = userEvent.setup()
  render(<App backend={backend} />)
  await screen.findByTestId('asset-row-asset-1')
  await user.click(screen.getByRole('button', { name: '新建连接' }))
  act(() => requestQuit())
  const quit = within(screen.getByRole('dialog', { name: '停止传输并退出？' }))
  act(() => quit.getByRole('button', { name: '取消' }).focus())
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
  fireEvent(document.activeElement!, event)
  expect(event.defaultPrevented).toBe(false)
  await user.keyboard('{Enter}')
  expect(screen.queryByRole('dialog', { name: '停止传输并退出？' })).not.toBeInTheDocument()
  expect(backend.startSSHSession).not.toHaveBeenCalled()
  await user.keyboard('{ArrowDown}')
  expect(within(screen.getByRole('dialog', { name: '快速连接' })).getAllByRole('row')[1]).toHaveAttribute('aria-selected', 'true')
})
