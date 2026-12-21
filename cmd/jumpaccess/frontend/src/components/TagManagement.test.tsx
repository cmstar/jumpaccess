import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { TagCatalog, TagDefinition } from '../lib/tags'
import { TagManagement } from './TagManagement'
import tagStyles from './Tags.css?inline'

const purpose: TagDefinition = {
  id: 'purpose', name: '用途', type: 'string', multi: true, color: '#9952D8', scopes: [], options: [],
}
const env: TagDefinition = {
  ...purpose, id: 'env', name: '环境', type: 'enum', multi: false,
  options: [{ id: 'prod', name: '生产', color: '#E4484F' }, { id: 'dev', name: '开发', color: '' }],
}
const catalog: TagCatalog = {
  revision: 2, definitions: [purpose, env],
  records: { first: { purpose: ['不可出现在预览中的值', 'API'] }, second: { purpose: ['Web'] } },
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const preview = () => screen.getByRole('group', { name: '标签预览' })

test('新建和编辑标签沿用设置页的内容宽度，表单属性各占一行', () => {
  render(<><style>{tagStyles}</style><TagManagement catalog={catalog} onChange={vi.fn()} /></>)
  function checkLayout() {
    const name = screen.getByLabelText('标签名称')
    const fields = name.closest('.tag-properties')
    expect(fields).toHaveStyle({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' })
    for (const control of [screen.getByLabelText('值类型'), button(/^适用范围/), screen.getByLabelText('允许多值'), screen.getByLabelText('显示标签名称')]) {
      expect(fields).toContainElement(control)
    }
    expect(name.closest('.settings-content')).toContainElement(name.closest('form'))
  }
  checkLayout()
  fireEvent.click(button('新建标签'))
  checkLayout()
})

test('预览使用值类型示例，不取资产值，未使用的标签也能预览', () => {
  render(<TagManagement catalog={catalog} onChange={vi.fn()} />)
  expect(preview()).toHaveTextContent('预览')
  expect(preview()).toHaveTextContent('用途: 示例文本')
  expect(screen.queryByText('不可出现在预览中的值')).not.toBeInTheDocument()
  for (const [type, sample] of [['number', '123'], ['boolean', '是'], ['flag', '用途']]) {
    fireEvent.change(screen.getByLabelText('值类型'), { target: { value: type } })
    expect(preview()).toHaveTextContent(sample)
  }
  fireEvent.click(button('管理环境'))
  expect(preview()).toHaveTextContent('环境: 生产')
  expect(preview().querySelectorAll('.tag-chip')).toHaveLength(1)
})

test('新旧标签默认显示名称，关闭后实时预览，保存保留选择，标记不重复显示名称', async () => {
  const onChange = vi.fn().mockResolvedValue(catalog)
  render(<TagManagement catalog={catalog} onChange={onChange} />)
  const toggle = () => screen.getByRole('switch', { name: '显示标签名称' })
  expect(toggle()).toBeChecked()
  fireEvent.click(toggle())
  expect(toggle()).not.toBeChecked()
  expect(within(preview()).getByText('示例文本')).toBeVisible()
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith({ revision: 2, action: 'save', definition: { ...purpose, showName: false } })
  await screen.findByText('已保存')
  fireEvent.click(button('新建标签'))
  expect(toggle()).toBeChecked()
  fireEvent.change(screen.getByLabelText('标签名称'), { target: { value: 'CPU核数' } })
  fireEvent.change(screen.getByLabelText('值类型'), { target: { value: 'number' } })
  expect(preview()).toHaveTextContent('CPU核数: 123')
  fireEvent.change(screen.getByLabelText('值类型'), { target: { value: 'flag' } })
  expect(screen.queryByRole('switch', { name: '显示标签名称' })).not.toBeInTheDocument()
  expect(within(preview()).getByText('CPU核数')).toBeVisible()
})

test('允许多值沿用设置页开关，切换只改草稿，保存后才写入', async () => {
  const onChange = vi.fn().mockResolvedValue(catalog)
  render(<TagManagement catalog={catalog} onChange={onChange} />)
  const multi = () => screen.getByRole('switch', { name: '允许多值' })
  expect(multi()).toHaveClass('switch', 'on')
  fireEvent.click(multi())
  expect(multi()).not.toBeChecked()
  expect(multi()).not.toHaveClass('on')
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(button('取消'))
  expect(multi()).toBeChecked()
  fireEvent.click(screen.getByText('允许多值'))
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith({ revision: 2, action: 'save', definition: { ...purpose, multi: false } })
  await screen.findByText('已保存')
})

test('新建定义按类型采用与 CLI 一致的多值默认值，已有标签保留设置', () => {
  render(<TagManagement catalog={catalog} onChange={vi.fn()} />)
  const type = () => screen.getByLabelText('值类型')
  const multi = () => screen.getByRole('switch', { name: '允许多值' })
  fireEvent.change(type(), { target: { value: 'number' } })
  expect(multi()).toBeChecked()
  fireEvent.click(button('新建标签'))
  expect(multi()).toBeChecked()
  fireEvent.change(type(), { target: { value: 'number' } })
  expect(multi()).not.toBeChecked()
  fireEvent.change(type(), { target: { value: 'enum' } })
  expect(multi()).not.toBeChecked()
  expect(preview()).toHaveTextContent('示例选项')
  fireEvent.click(multi())
  expect(multi()).toBeChecked()
  for (const value of ['flag', 'boolean']) {
    fireEvent.change(type(), { target: { value } })
    expect(screen.queryByRole('switch', { name: '允许多值' })).not.toBeInTheDocument()
  }
})

test('适用范围的类别、类型和当前选择都有图标，复选框仍可按名称选择', () => {
  render(<TagManagement catalog={catalog} onChange={vi.fn()} />)
  const trigger = button(/^适用范围/)
  fireEvent.click(trigger)
  const reset = button('全部资产')
  expect(reset.querySelector('svg')).toHaveClass('lucide-boxes')
  for (const checkbox of screen.getAllByRole('checkbox')) {
    expect(checkbox.closest('label')?.querySelector('svg, img')).toHaveAttribute('aria-hidden', 'true')
  }
  const host = screen.getByRole('checkbox', { name: '主机' })
  const windows = screen.getByRole('checkbox', { name: 'Windows' })
  expect(host.closest('label')?.querySelector('svg')).toHaveClass('lucide-server')
  expect(windows.closest('label')?.querySelector('img')).toHaveAttribute('data-product', 'windows')
  expect(screen.getByLabelText('LDAP').closest('label')?.querySelector('svg')).toHaveClass('lucide-contact')
  const mysql = screen.getByLabelText('MySQL').closest('label')?.querySelector('img')
  expect(mysql).toHaveAttribute('data-product', 'mysql')
  expect(screen.getByLabelText('MariaDB').closest('label')?.querySelector('img')).toHaveAttribute('data-product', 'mariadb')
  fireEvent.error(mysql!)
  expect(screen.getByLabelText('MySQL').closest('label')?.querySelector('svg')).toHaveClass('lucide-database')
  fireEvent.click(windows)
  expect(trigger.querySelector('img')).toHaveAttribute('data-product', 'windows')
  fireEvent.click(screen.getByLabelText('数据库'))
  expect(trigger).toHaveAccessibleName('适用范围，Windows、数据库')
  expect(trigger.querySelector('.lucide-boxes')).toBeInTheDocument()
  fireEvent.click(reset)
  expect(trigger).toHaveAccessibleName('适用范围，全部资产')
  expect(windows).not.toBeChecked()
})

test('颜色面板支持连续试色，点击表单其他位置保持展开，再点颜色框收起', () => {
  const onChange = vi.fn()
  render(<TagManagement catalog={catalog} onChange={onChange} />)
  const trigger = button(/^默认颜色/)
  fireEvent.click(trigger)
  for (const [name, color] of [['蓝色', '#357CE9'], ['红色', '#E4484F']]) {
    fireEvent.click(button(name))
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger).toHaveTextContent(name)
    expect(button(name)).toHaveAttribute('aria-pressed', 'true')
    expect(preview().querySelector('.tag-chip')).toHaveStyle({ '--tag-color': color })
    fireEvent.click(screen.getByLabelText('标签名称'))
  }
  expect(button('蓝色')).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(trigger)
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('group', { name: '预设颜色' })).not.toBeInTheDocument()
  expect(trigger).toHaveTextContent('红色')
  expect(onChange).not.toHaveBeenCalled()
})

test('默认颜色和枚举选项提供色块、自定义色及跟随默认，保留选项 ID 和范围', async () => {
  const onChange = vi.fn().mockResolvedValue(catalog)
  render(<TagManagement catalog={catalog} onChange={onChange} />)
  fireEvent.click(button('管理环境'))
  fireEvent.click(button(/^默认颜色/))
  const palette = within(screen.getByRole('group', { name: '预设颜色' }))
  expect(palette.getAllByRole('button')).toHaveLength(12)
  expect(palette.getByRole('button', { name: '蓝色' }).querySelector('.tag-swatch')).toHaveStyle({ backgroundColor: '#357CE9' })
  fireEvent.click(button('自定义颜色'))
  fireEvent.change(screen.getByLabelText('HEX'), { target: { value: '#1A2B3C' } })
  fireEvent.click(button('确定'))
  expect(button(/^默认颜色/)).toHaveAttribute('aria-expanded', 'true')
  expect(button('自定义颜色')).toBeVisible()
  expect(button(/^开发颜色/)).toHaveTextContent('跟随默认')
  expect(button(/^开发颜色/).querySelector('.tag-swatch')).toHaveStyle({ backgroundColor: '#1A2B3C' })
  expect(button(/^生产颜色/).querySelector('.tag-swatch')).toHaveStyle({ backgroundColor: '#E4484F' })
  fireEvent.click(button(/^生产颜色/))
  fireEvent.click(button('跟随默认'))
  expect(button(/^生产颜色/)).toHaveAttribute('aria-expanded', 'true')
  expect(button(/^默认颜色/)).toHaveAttribute('aria-expanded', 'true')
  expect(button('跟随默认')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.change(screen.getByDisplayValue('开发'), { target: { value: '研发' } })
  fireEvent.click(button(/^适用范围/))
  fireEvent.click(screen.getByLabelText('Linux'))
  fireEvent.click(screen.getByLabelText('数据库'))
  fireEvent.click(button('保存'))
  expect(onChange).toHaveBeenCalledWith({
    revision: 2, action: 'save', definition: {
      ...env, color: '#1A2B3C', scopes: ['type:linux', 'category:database'],
      options: [{ id: 'prod', name: '生产', color: '' }, { id: 'dev', name: '研发', color: '' }],
    },
  })
  await screen.findByText('已保存')
})

test('删除提示按所有本地资产去重并计入全部标签值，取消时不写入', async () => {
  const onChange = vi.fn().mockResolvedValue({ ...catalog, definitions: [env] })
  render(<TagManagement catalog={catalog} onChange={onChange} />)
  fireEvent.click(button('删除标签'))
  const confirm = screen.getByRole('dialog', { name: '删除标签' })
  expect(confirm).toHaveTextContent('2 台资产')
  expect(confirm).toHaveTextContent('3 条')
  expect(confirm).toHaveTextContent('无法撤销')
  fireEvent.click(within(confirm).getByText('取消'))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(button('删除标签'))
  fireEvent.click(button('确认删除'))
  expect(onChange).toHaveBeenCalledWith({ action: 'delete', revision: 2, tagId: 'purpose' })
  await screen.findByText('已删除')
})

test('外部更新不应丢弃本地定义草稿或覆盖最新定义', () => {
  const onChange = vi.fn()
  const { rerender } = render(<TagManagement catalog={catalog} onChange={onChange} />)
  fireEvent.change(screen.getByLabelText('标签名称'), { target: { value: '本地草稿' } })
  const fresh = { ...catalog, revision: 3, definitions: [{ ...purpose, name: '其他入口改名' }] }
  rerender(<TagManagement catalog={fresh} onChange={onChange} />)
  expect(screen.getByLabelText('标签名称')).toHaveValue('本地草稿')
  expect(button('保存')).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('已更新')
  fireEvent.click(button('取消'))
  expect(screen.getByLabelText('标签名称')).toHaveValue('其他入口改名')
  expect(onChange).not.toHaveBeenCalled()
})

test('选择自定义颜色后可用键盘微调，取消不修改默认色', () => {
  render(<TagManagement catalog={catalog} onChange={vi.fn()} />)
  fireEvent.click(button(/^默认颜色/))
  fireEvent.click(button('自定义颜色'))
  fireEvent.keyDown(button(/调整饱和度/), { key: 'ArrowDown' })
  expect(screen.getByLabelText('HEX')).not.toHaveValue(purpose.color)
  fireEvent.keyDown(screen.getByLabelText('HEX'), { key: 'Escape' })
  expect(button(/^默认颜色/)).toHaveTextContent('紫色')
})
