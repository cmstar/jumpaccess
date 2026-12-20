import { expect, test } from 'vitest'
import type { Asset } from '../lib/backend'
import type { TagCatalog } from '../lib/tags'
import { matchAsset, parseAssetSearch, searchAssets } from './assetSearch'
import { filterQuickAssets } from './useQuickSearch'

const asset: Asset = {
  id: 'a', name: 'server-01', address: '192.168.3.7', type: 'Linux', category: 'Host',
  aliases: ['web1', 'ops'].map(name => ({ name, asset: 'a', account: '', organization: '' })),
}

const catalog: TagCatalog = {
  revision: 1,
  definitions: [
    { id: 'use', name: '用途', color: '#334455', type: 'string', multi: true, scopes: [], options: [] },
    { id: 'watch', name: '重点关注', color: '#334455', type: 'flag', multi: false, scopes: [], options: [] },
  ],
  records: { a: { use: ['Order API', '10.0.1.11', '订单 "蓝组"'], watch: [''] }, b: { use: ['Order', 'API', '10.0.1.1'] } },
}

test('搜索保留引号内空白和双写引号，输入中的短语仍预览结果', () => {
  expect(parseAssetSearch('  生产   "Order  API"  ""  "订单 ""蓝组"""  ')).toEqual({ terms: ['生产', 'order  api', '订单 "蓝组"'], openQuote: false })
  expect(parseAssetSearch('""""').terms).toEqual(['"'])
  expect(parseAssetSearch('web "Order API')).toEqual({ terms: ['web', 'order api'], openQuote: true })
  expect(parseAssetSearch('ab"cd "xy"z').terms).toEqual(['ab"cd', '"xy"z'])
  expect(parseAssetSearch('"a b"c "x""y"z').terms).toEqual(['"a', 'b"c', '"x""y"z'])
})

test('关键词可跨值、别名和字段，短语仅在单个值内匹配，精确命中优先', () => {
  const assets = [asset, { ...asset, id: 'b', name: 'server-02', aliases: [] }]
  const find = (query: string) => searchAssets(assets, parseAssetSearch(query).terms, catalog).map(a => a.id)
  expect(find('order api server')).toEqual(['a', 'b'])
  expect(find('Server "Order API"')).toEqual(['a'])
  expect(find('web1 重点关注 "订单 ""蓝组"""')).toEqual(['a'])
  expect(find('用途')).toEqual([])
  expect(find('10.0.1.1')).toEqual(['b', 'a'])
  expect(find('order missing')).toEqual([])
})

test('标签单独命中使用资产入口，必要的别名只绑定匹配项，跨别名不猜账号', () => {
  expect(matchAsset(asset, ['order'], catalog)?.aliases).toEqual([])
  expect(matchAsset(asset, ['order', 'web1'], catalog)?.aliases).toEqual(asset.aliases.slice(0, 1))
  expect(matchAsset(asset, ['order', 'web1', 'ops'], catalog)).toMatchObject({ direct: true, aliases: [] })
  expect(matchAsset(asset, ['server'], catalog)).toMatchObject({ direct: true, aliases: asset.aliases })
})

test('快速连接保留同名的绑定别名，完整别名不会被同值标签挤出结果', () => {
  const records = { ...catalog.records, a: { use: ['ops'] } }
  const matched = matchAsset(asset, ['ops'], { ...catalog, records })
  expect(matched).toMatchObject({ direct: true, aliases: [asset.aliases[1]] })
  const many = Array.from({ length: 21 }, (_, index) => ({ ...asset, id: 'other-' + index, aliases: [] }))
  const all = Object.fromEntries([...many, asset].map(item => [item.id, { use: ['ops'] }]))
  expect(filterQuickAssets([...many, asset], ['ops'], { ...catalog, records: all })[0]).toBe(asset)
})
