import type { MCPConfig, MCPStatus } from './mcpTypes'

export function listenScope(host: string) {
  if (host === 'localhost') return 'loopback'
  const ipv4 = /^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$/.test(host) && host.split('.').every(part => Number(part) <= 255)
  if (ipv4) return host.startsWith('127.') ? 'loopback' : 'lan'
  if (!host.includes(':') || !/^[0-9a-f:.]+$/i.test(host)) return 'invalid'
  try {
    const ipv6 = new URL(`http://[${host}]/`).hostname
    return ipv6 === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(ipv6) ? 'loopback' : 'lan'
  } catch { return 'invalid' }
}

export function validateMCPAddress(config: Pick<MCPConfig, 'listenHost' | 'allowLAN' | 'allowURLToken'>) {
  const scope = listenScope(config.listenHost)
  if (scope === 'invalid') throw new Error('监听地址必须为 IP 或 localhost')
  if (config.allowURLToken && (config.allowLAN || scope !== 'loopback')) throw new Error('MCP URL Token 仅限本机监听，请使用回环地址并关闭局域网访问')
  if (scope !== 'loopback' && !config.allowLAN) throw new Error('非回环监听需要开启允许局域网访问')
}

export function mcpURL(config: MCPConfig) {
  const host = config.listenHost.includes(':') ? `[${config.listenHost}]` : config.listenHost
  return `${config.tlsCert ? 'https' : 'http'}://${host}:${config.port}/mcp`
}

// 外部实例描述只用于展示，不能将保存的凭据拼到未经核对的地址上。
export function currentURLToken(status: MCPStatus) {
  const { config, instance } = status
  if (!instance?.config.allowURLToken || !config.allowURLToken || status.restartRequired || status.error || !status.tokenConfigured) return
  if (config.allowLAN || instance.config.allowLAN || listenScope(config.listenHost) !== 'loopback') return
  if (instance.url !== mcpURL(config) || instance.url !== mcpURL(instance.config)) return
  return config.token
}
