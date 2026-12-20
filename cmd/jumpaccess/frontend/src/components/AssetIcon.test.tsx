import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { AssetIcon } from './AssetIcon'

test.each([
  ['linux', 'linux'], ['Unix', 'linux'], ['windows', 'windows'], ['windows_ad', 'windows'], ['macos', 'macos'],
  ['mysql', 'mysql'], ['mariadb', 'mariadb'], ['postgresql', 'postgresql'], ['Oracle', 'oracle'],
  ['sqlserver', 'sqlserver'], ['redis', 'redis'], ['mongodb', 'mongodb'], ['clickhouse', 'clickhouse'],
  ['dameng', 'dameng'], ['db2', 'db2'], ['cisco', 'cisco'], ['huawei', 'huawei'],
  ['k8s', 'kubernetes'], ['Kubernetes', 'kubernetes'], ['vmware', 'vmware'], ['ChatGPT', 'chatgpt'],
])('使用稳定类型标识 %s 加载本地 %s 图标，保留显示名称', (typeValue, product) => {
  render(<AssetIcon asset={{ type: '本地化类型', category: '本地化类别', typeValue }} />)
  const icon = screen.getByRole('img', { name: '本地化类型 资产' })
  expect(icon.tagName).toBe('IMG')
  expect(icon).toHaveAttribute('data-product', product)
  expect(icon.getAttribute('src')).toMatch(/^(?:data:image\/svg\+xml|\/src\/assets\/asset-icons\/)/)
})

test.each([
  ['website', 'web', '网站', 'globe'],
  ['ldap', 'ds', '目录服务', 'contact'],
  ['general', 'device', '其他设备', 'network'],
  ['h3c', 'device', 'H3C', 'network'],
  ['vsphere', 'cloud', 'vSphere', 'cloud'],
  ['custom-db', 'database', '自定义数据库', 'database'],
  ['future', 'future-category', '未来平台', 'box'],
  ['constructor', '__proto__', '自定义平台', 'box'],
])('缺少产品图标时按类型 %s 和类别 %s 回退', (typeValue, categoryValue, type, glyph) => {
  render(<AssetIcon asset={{ type, category: '本地化类别', typeValue, categoryValue }} />)
  expect(screen.getByRole('img', { name: `${type} 资产` })).toHaveClass(`lucide-${glyph}`)
})

test('缺少类型标识时识别名称，图片加载失败时降级，切换产品后显示新图标', () => {
  const { rerender } = render(<AssetIcon asset={{ type: 'MySQL', category: 'Database' }} />)
  const icon = screen.getByRole('img', { name: 'MySQL 资产' })
  const mysql = icon.getAttribute('src')
  expect(icon).toHaveAttribute('data-product', 'mysql')
  fireEvent.error(icon)
  expect(screen.getByRole('img', { name: 'MySQL 资产' })).toHaveClass('lucide-database')
  rerender(<AssetIcon asset={{ type: 'MariaDB', category: 'Database' }} />)
  const mariadb = screen.getByRole('img', { name: 'MariaDB 资产' })
  expect(mariadb).toHaveAttribute('data-product', 'mariadb')
  expect(mariadb.getAttribute('src')).not.toBe(mysql)
})
