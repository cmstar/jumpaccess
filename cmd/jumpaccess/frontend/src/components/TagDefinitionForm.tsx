import { useId, useState, type ReactNode } from 'react'
import { Boxes, ChevronDown, Minus, Plus } from 'lucide-react'
import { newTagDefinition, tagApplies, tagShowsName, type TagCatalog, type TagDefinition, type TagOption } from '../lib/tags'
import type { Asset } from '../lib/backend'
import { assetTypeGroups } from '../model/assetTypes'
import { AssetIcon } from './AssetIcon'
import { TagChip, TagColor } from './TagColor'

export const tagTypeNames = { string: '字符串', number: '数值', boolean: '布尔', flag: '标记', enum: '枚举' }

const scopeLabels = new Map<string, string>()
for (const [category, label, types] of assetTypeGroups) {
  scopeLabels.set('category:' + category, label)
  for (const type of types) scopeLabels.set('type:' + type.toLowerCase(), type)
}

function ScopeIcon({ scope }: { scope?: string }) {
  if (!scope) return <Boxes aria-hidden="true" />
  const [kind, value] = scope.split(':')
  return <AssetIcon decorative asset={{ category: kind === 'category' ? value : '', type: kind === 'type' ? value : '' }} />
}

function ScopeSelect({ scopes, onChange }: { scopes: string[]; onChange: (scopes: string[]) => void }) {
  const [open, setOpen] = useState(false)
  const description = scopes.map(scope => scopeLabels.get(scope) || scope).join('、') || '全部资产'
  function choose(scope: string) {
    const checked = scopes.includes(scope)
    return <label className="tag-check" key={scope}>
      <input autoComplete="off" type="checkbox" checked={checked}
        onChange={() => onChange(checked ? scopes.filter(value => value !== scope) : [...scopes, scope])} />
      <ScopeIcon scope={scope} />
      {scopeLabels.get(scope) || scope}
    </label>
  }
  return <div className="tag-field" onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
    适用范围
    <button type="button" className="tag-select" aria-expanded={open} aria-label={'适用范围，' + description} onClick={() => setOpen(!open)}>
      <ScopeIcon scope={scopes.length === 1 ? scopes[0] : undefined} />
      <span title={description}>{description}</span><ChevronDown />
    </button>
    {open && <div className="tag-scopes">
      <button type="button" className="button secondary small" aria-pressed={!scopes.length} onClick={() => onChange([])}>
        <ScopeIcon />全部资产
      </button>
      {assetTypeGroups.map(([category, , types]) => <div key={category} className="tag-scope-row">
        {choose('category:' + category)}
        <div>{types.map(type => choose('type:' + type.toLowerCase()))}</div>
      </div>)}
      {scopes.filter(scope => !scopeLabels.has(scope)).map(choose)}
    </div>}
  </div>
}

function TagPreview({ draft }: { draft: TagDefinition }) {
  const samples = { string: '示例文本', number: '123', boolean: 'true', flag: '', enum: '示例选项' }
  const option = draft.type === 'enum' ? draft.options.find(item => item.name.trim()) : undefined
  const name = draft.name.trim() || (draft.type === 'flag' ? '示例标记' : '示例标签')
  return <div className="tag-preview" role="group" aria-label="标签预览">
    预览
    <TagChip standalone definition={{ ...draft, name }} value={option?.name ?? samples[draft.type]} />
  </div>
}

function TagSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  const id = useId()
  return <div className="setting-row">
    <label htmlFor={id}>{label}</label>
    <button id={id} type="button" role="switch" aria-checked={checked}
      className={checked ? 'switch on' : 'switch'} onClick={() => onChange(!checked)}>
      <span />
    </button>
  </div>
}

interface DefinitionFormProps {
  catalog: TagCatalog
  initial?: TagDefinition
  asset?: Asset
  busy?: boolean
  error?: string
  status?: string
  onSubmit: (definition: TagDefinition) => void
  onCancel: () => void
  children?: ReactNode
}

const blankOption = { id: '', name: '', color: '' }

export function TagDefinitionForm({ catalog, initial, busy, asset, error, status, onSubmit, onCancel, children }: DefinitionFormProps) {
  const [edit, setEdit] = useState<{ draft: TagDefinition; revision: number }>()
  const draft = edit?.draft || initial || newTagDefinition()
  const [problem, setProblem] = useState('')
  const stale = !busy && edit && edit.revision !== catalog.revision
  const alert = stale ? '标签已更新，请取消后重新编辑。' : problem || error
  const single = draft.type === 'flag' || draft.type === 'boolean'
  function patch(data: Partial<TagDefinition>) {
    setEdit({ draft: { ...draft, ...data }, revision: edit?.revision ?? catalog.revision })
    setProblem('')
  }
  function editOption(index: number, fields: Partial<TagOption>) {
    patch({ options: draft.options.map((option, i) => i === index ? { ...option, ...fields } : option) })
  }
  function submit() {
    const name = draft.name.trim()
    if (!name) return setProblem('请输入标签名称')
    if (catalog.definitions.some(tag => tag.id !== draft.id && tag.name.toLowerCase() === name.toLowerCase())) {
      return setProblem('该标签名称已存在，请使用已有标签')
    }
    const options = draft.type === 'enum' ? draft.options.map(option => ({ ...option, name: option.name.trim() })) : []
    if (draft.type === 'enum') {
      if (options.length === 0 || options.some(option => !option.name)) return setProblem('请填写枚举选项名称')
      if (new Set(options.map(option => option.name)).size !== options.length) return setProblem('枚举选项名称不能重复')
    }
    if (asset && !tagApplies(draft, asset)) return setProblem('当前资产不在所选适用范围内')
    onSubmit({ ...draft, name, multi: !single && draft.multi, options })
  }
  return <form className="tag-form" autoComplete="off" onSubmit={event => { event.preventDefault(); if (!busy && !stale) submit() }}>
    <fieldset disabled={busy}>
      <div className="tag-heading">
        <h2>{initial?.id ? '编辑标签' : '新建标签'}</h2>
        <TagPreview draft={draft} />
      </div>
      <div className="tag-properties">
        <label className="tag-field">标签名称
          <input autoComplete="off" value={draft.name} onChange={event => patch({ name: event.target.value })} />
        </label>
        <label className="tag-field">值类型
          <select autoComplete="off" value={draft.type} onChange={event => {
            const type = event.target.value as TagDefinition['type']
            patch({
              type,
              multi: draft.id ? draft.multi : type === 'string',
              options: type === 'enum' && !draft.options.length ? [blankOption] : draft.options,
            })
          }}>
            {Object.entries(tagTypeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <ScopeSelect scopes={draft.scopes} onChange={scopes => patch({ scopes })} />
        {!single && <TagSwitch label="允许多值" checked={draft.multi} onChange={multi => patch({ multi })} />}
        {draft.type !== 'flag' && <TagSwitch label="显示标签名称" checked={tagShowsName(draft)} onChange={showName => patch({ showName })} />}
      </div>
      <div className="tag-field">
        默认颜色<TagColor label="默认颜色" value={draft.color} onChange={color => patch({ color })} />
      </div>
      {draft.type === 'enum' && <div className="tag-options">
        <div className="tag-heading"><h3>枚举选项</h3>
          <button type="button" className="button ghost small" onClick={() => patch({ options: [...draft.options, blankOption] })}><Plus />添加选项</button>
        </div>
        {draft.options.map((option, index) => <div className="tag-option" key={option.id || index}>
          <input autoComplete="off" aria-label={'枚举选项 ' + (index + 1)} placeholder="选项名称" value={option.name}
            onChange={event => editOption(index, { name: event.target.value })} />
          <TagColor value={option.color} inherited={draft.color} label={(option.name || '选项 ' + (index + 1)) + '颜色'}
            onChange={color => editOption(index, { color })} />
          <button type="button" className="icon-button" aria-label={'移除选项 ' + (option.name || (index + 1))}
            onClick={() => patch({ options: draft.options.filter((_, i) => i !== index) })}><Minus /></button>
        </div>)}
      </div>}
      {alert && <p role="alert" className="tag-error">{alert}</p>}
      <div className="tag-actions">
        {!stale && children}
        {status && !edit && <span role="status">{status}</span>}
        <button type="button" className="button secondary" onClick={onCancel}>取消</button>
        <button type="submit" className="button primary" disabled={stale}>{asset ? '下一步' : '保存'}</button>
      </div>
    </fieldset>
  </form>
}
