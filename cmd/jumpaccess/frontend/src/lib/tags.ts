import type { Asset } from './backend'

export interface TagOption {
  id: string
  name: string
  color: string
}

export interface TagDefinition extends TagOption {
  type: 'string' | 'number' | 'boolean' | 'flag' | 'enum'
  multi: boolean
  showName?: boolean
  scopes: string[]
  options: TagOption[]
}

export interface TagCatalog {
  revision: number
  definitions: TagDefinition[]
  records: Record<string, Record<string, string[]>>
}

export interface TagChange {
  revision: number
  action: 'save' | 'delete' | 'set' | 'remove'
  definition?: TagDefinition
  tagId?: string
  assetId?: string
  profile?: string
  organization?: string
  values?: string[]
}

export type SaveTagChange = (change: TagChange) => Promise<TagCatalog>

export function emptyTagCatalog(): TagCatalog {
  return { revision: 0, definitions: [], records: {} }
}

export function newTagDefinition(): TagDefinition {
  return { id: '', name: '', type: 'string', color: '#357CE9', multi: true, showName: true, options: [], scopes: [] }
}

export function tagApplies(def: TagDefinition, asset: Pick<Asset, 'categoryValue' | 'category' | 'typeValue' | 'type'>): boolean {
  const category = 'category:' + (asset.categoryValue || asset.category).toLowerCase()
  const type = 'type:' + (asset.typeValue || asset.type).toLowerCase()
  return !def.scopes.length || def.scopes.includes(category) || def.scopes.includes(type)
}

export function tagIssue(def: TagDefinition, values: string[], asset: Parameters<typeof tagApplies>[1]): string {
  if (!tagApplies(def, asset)) return '已超出适用范围'
  if (!def.multi && values.length > 1) return '此标签只允许一个值'
  if (def.type === 'flag') return values.length === 1 && values[0] === '' ? '' : '无值标记不能携带值'
  if (!values.length || values.some(value => !value.trim())) return '请填写标签值'
  if (new Set(values).size !== values.length) return '标签值不能重复'
  switch (def.type) {
    case 'number':
      if (values.some(value => !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value))) return '需要有效的数值'
      break
    case 'boolean':
      if (values.some(value => value !== 'true' && value !== 'false')) return '请选择是或否'
      break
    case 'enum':
      if (values.some(value => !def.options.some(option => option.name === value))) return '枚举选项不存在'
      break
  }
  return ''
}

export function tagColor(def: TagDefinition, value: string): string {
  if (def.type === 'enum') return def.options.find(option => option.name === value)?.color || def.color
  return def.color
}

export function tagShowsName(def: TagDefinition): boolean {
  return def.type === 'flag' || def.showName !== false
}

export function tagText(def: TagDefinition, value: string): string {
  if (def.type === 'boolean') {
    if (value === 'true') return '是'
    if (value === 'false') return '否'
  }
  return value || def.name
}

// 保留原文匹配。类型变化后，异常记录也可能还有旧值。
export function tagKeywords(def: TagDefinition, value: string): string[] {
  if (def.type === 'flag') return value ? [def.name, value] : [def.name]
  if (def.type === 'boolean' && (value === 'true' || value === 'false')) return [value, tagText(def, value)]
  return [value]
}

export function tagSearchValues(catalog: TagCatalog, assetId: string): string[] {
  const record = catalog.records[assetId.toLowerCase()]
  if (!record) return []
  return catalog.definitions.flatMap(def => (record[def.id] || []).flatMap(value => tagKeywords(def, value)))
}
