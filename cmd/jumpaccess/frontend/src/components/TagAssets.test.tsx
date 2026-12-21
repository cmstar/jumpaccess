import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { Asset } from '../lib/backend'
import { type TagCatalog, type TagDefinition, tagSearchValues, tagIssue } from '../lib/tags'
import { AssetTags, TagSummary } from './TagAssets'
import { NotificationProvider } from './Notifications'

const asset: Asset = {
  id: 'abc', name: 'web', aliases: [], type: 'Linux', category: '主机', categoryValue: 'host', typeValue: 'linux', address: '192.0.2.1',
}
const ip: TagDefinition = {
  id: 'ip', name: '内网 IP', type: 'string', color: '#357CE9', multi: true, options: [], scopes: ['category:host'],
}
const cpu: TagDefinition = { ...ip, id: 'cpu', name: 'CPU 核数', type: 'number', multi: false }
const catalog: TagCatalog = {
  revision: 9, definitions: [
    ip, cpu, { ...cpu, id: 'watch', name: '重点关注', type: 'flag' },
    { ...cpu, id: 'system', name: '定期备份', type: 'boolean' },
    { ...ip, id: 'db', name: '数据库版本', scopes: ['category:database'] },
  ],
  records: { abc: { ip: ['10.0.1.11', '10.0.2.11'], cpu: ['八核'], watch: [''], system: ['false'] } },
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
function openAsset(data = catalog) {
  const onChange = vi.fn().mockResolvedValue(data)
  render(<NotificationProvider><AssetTags profile="test" organization="org" asset={asset} catalog={data} onManage={vi.fn()} onChange={onChange} /></NotificationProvider>)
  return onChange
}

test('普通标签仅搜索值，标记搜索名称，异常原文与布尔显示值可搜索', () => {
  const fields = tagSearchValues(catalog, asset.id)
  expect(fields).toEqual(expect.arrayContaining(['10.0.1.11', '10.0.2.11', '八核', '重点关注', 'false', '否']))
  expect(fields).not.toContain('内网 IP')
  expect(tagIssue(cpu, ['008'], asset)).toBe('')
  expect(tagIssue(cpu, ['1e4'], asset)).toBeTruthy()
  expect(tagIssue({ ...ip, scopes: ['type:windows'] }, ['a'], asset)).toBeTruthy()
  expect(tagIssue({ ...ip, multi: false }, ['a', 'b'], asset)).toBeTruthy()
  expect(tagIssue({ ...ip, type: 'enum' }, ['已删除的选项'], asset)).toBeTruthy()
})

test('资产列表显示匹配值并折叠余量，快速连接只显示匹配值', () => {
  const { rerender } = render(<TagSummary catalog={catalog} asset={asset} terms={['10.0.2']} limit={1} />)
  expect(screen.getByText('内网 IP: 10.0.2.11')).toBeVisible()
  expect(screen.getByText('+4')).toBeVisible()
  rerender(<TagSummary catalog={catalog} asset={asset} terms={['重点关注']} onlyMatches />)
  expect(screen.getByText('重点关注')).toBeVisible()
  expect(screen.queryByText('+4')).not.toBeInTheDocument()
  rerender(<TagSummary catalog={catalog} asset={asset} terms={['否']} onlyMatches />)
  expect(screen.getByText('定期备份: 否')).toBeVisible()
  rerender(<TagSummary catalog={catalog} asset={asset} terms={['定期备份']} onlyMatches />)
  expect(screen.queryByText('定期备份: 否')).not.toBeInTheDocument()
})

test('同值的不同标签默认各自展示名称，关闭只影响指定标签，多值分别标注', () => {
  const data: TagCatalog = {
    revision: 1,
    definitions: [cpu, { ...cpu, id: 'ram', name: '内存(GB)' }, ip, { ...ip, id: 'env', name: '环境', showName: false }],
    records: { abc: { cpu: ['4'], ram: ['4'], ip: ['10.0.0.1', '10.0.0.2'], env: ['生产'] } },
  }
  render(<TagSummary catalog={data} asset={asset} limit={5} />)
  for (const text of ['CPU 核数: 4', '内存(GB): 4', '内网 IP: 10.0.0.1', '内网 IP: 10.0.0.2', '生产']) {
    expect(screen.getByText(text)).toBeVisible()
  }
  expect(screen.getByTitle('环境 · 生产')).toHaveTextContent(/^生产$/)
  expect(tagSearchValues(data, asset.id)).toEqual(['4', '4', '10.0.0.1', '10.0.0.2', '生产'])
})

test('按组编辑并校验原始值，已有其他异常不阻止修改单个标签', async () => {
  const onChange = openAsset()
  expect(screen.getByText('八核')).toBeVisible()
  expect(button('复制10.0.1.11')).toHaveTextContent(/^10\.0\.1\.11$/)
  fireEvent.click(button('编辑内网 IP'))
  fireEvent.click(button('增加一个值'))
  fireEvent.change(screen.getAllByLabelText('内网 IP 的值')[2], { target: { value: '10.0.2.11' } })
  fireEvent.click(button('保存'))
  expect(screen.getByRole('alert')).toHaveTextContent('重复')
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.change(screen.getAllByLabelText('内网 IP 的值')[2], { target: { value: '10.0.3.11' } })
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith({
    action: 'set', profile: 'test', organization: 'org', revision: 9, assetId: 'abc', tagId: 'ip',
    values: ['10.0.1.11', '10.0.2.11', '10.0.3.11'],
  })
  await screen.findByRole('button', { name: '编辑内网 IP' })
})

test('收窄范围后的原始记录可以移除，禁止写入', async () => {
  const onChange = openAsset({ ...catalog, records: { abc: { db: ['8.0'] } } })
  fireEvent.click(button('编辑数据库版本'))
  expect(screen.getByText('8.0')).toBeVisible()
  expect(screen.queryByRole('button', { name: '保存' })).not.toBeInTheDocument()
  fireEvent.click(button('移除'))
  expect(onChange).toHaveBeenCalledWith({ action: 'remove', profile: 'test', organization: 'org', revision: 9, assetId: 'abc', tagId: 'db' })
  await screen.findByRole('button', { name: '编辑数据库版本' })
})

test('多值收窄到单值时不自动取舍，显式修正后保留数值原文', async () => {
  const onChange = openAsset({ ...catalog, records: { abc: { cpu: ['001', '002'] } } })
  fireEvent.click(button('编辑CPU 核数'))
  expect(screen.getAllByLabelText('CPU 核数 的值')).toHaveLength(2)
  fireEvent.click(button('保存'))
  expect(screen.getByRole('alert')).toHaveTextContent('只允许一个值')
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(button('移除第 1 个值'))
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tagId: 'cpu', values: ['002'] }))
  await screen.findByRole('button', { name: '编辑CPU 核数' })
})

test('枚举旧值失效后可手工修正，写入失败保留所选值供重试', async () => {
  const env: TagDefinition = {
    ...ip, id: 'env', name: '环境', type: 'enum',
    options: [{ name: '研发', color: '', id: 'dev' }, { name: '生产', color: '', id: 'prod' }],
  }
  const onChange = openAsset({ ...catalog, definitions: [env], records: { abc: { env: ['开发'] } } })
  onChange.mockRejectedValueOnce(new Error('写入失败'))
  fireEvent.click(button('编辑环境'))
  expect(screen.getByLabelText('环境 的值')).toHaveValue('开发')
  fireEvent.click(button('保存'))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('环境 的值'), { target: { value: '研发' } })
  fireEvent.click(button('保存'))
  expect(await screen.findByRole('alert')).toHaveTextContent('写入失败')
  expect(screen.getByLabelText('环境 的值')).toHaveValue('研发')
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ tagId: 'env', values: ['研发'] }))
  await screen.findByRole('button', { name: '编辑环境' })
})

test('布尔和标记编辑提交约定的字符串，转换成标记前提示已有值', async () => {
  const onChange = openAsset({ ...catalog, records: { abc: { system: ['false'], watch: ['旧值'] } } })
  fireEvent.click(button('编辑定期备份'))
  fireEvent.change(screen.getByLabelText('定期备份 的值'), { target: { value: 'true' } })
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tagId: 'system', values: ['true'] }))
  fireEvent.click(await screen.findByRole('button', { name: '编辑重点关注' }))
  expect(screen.getByText('旧值')).toBeVisible()
  expect(screen.getByText(/清除原值/)).toBeVisible()
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tagId: 'watch', values: [''] }))
  await screen.findByRole('button', { name: '编辑重点关注' })
})

test('跨入口更新后保留当前编辑中的值并禁止按旧版本提交，取消后可看到最新数据', () => {
  const onChange = vi.fn()
  const view = (data: TagCatalog) => <NotificationProvider><AssetTags catalog={data} profile="test" organization="org"
    asset={asset} onManage={vi.fn()} onChange={onChange} /></NotificationProvider>
  const { rerender } = render(view(catalog))
  fireEvent.click(button('编辑CPU 核数'))
  fireEvent.change(screen.getByLabelText('CPU 核数 的值'), { target: { value: '016' } })
  rerender(view({ ...catalog, revision: 10, records: { abc: { cpu: ['032'] } } }))
  expect(screen.getByLabelText('CPU 核数 的值')).toHaveValue('016')
  expect(button('保存')).toBeDisabled()
  expect(button('移除')).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('已更新')
  fireEvent.click(button('取消'))
  expect(screen.getByText('032')).toBeVisible()
  expect(onChange).not.toHaveBeenCalled()
})

test('仅可选用适合的标签，行内创建定义和值一次提交', async () => {
  const onChange = openAsset({ ...catalog, records: {} })
  fireEvent.click(button('添加标签'))
  expect(screen.queryByRole('option', { name: '数据库版本' })).not.toBeInTheDocument()
  fireEvent.click(button('新建标签'))
  fireEvent.change(screen.getByLabelText('标签名称'), { target: { value: '负责人' } })
  expect(screen.getByRole('switch', { name: '显示标签名称' })).toBeChecked()
  fireEvent.click(screen.getByRole('switch', { name: '显示标签名称' }))
  fireEvent.click(screen.getByRole('switch', { name: '允许多值' }))
  fireEvent.click(button('下一步'))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('负责人 的值'), { target: { value: '李 四' } })
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith({
    action: 'set', profile: 'test', organization: 'org', revision: 9, assetId: 'abc',
    definition: expect.objectContaining({ id: '', name: '负责人', type: 'string', multi: false, showName: false }), values: ['李 四'],
  })
  await screen.findByRole('button', { name: '添加标签' })
})
