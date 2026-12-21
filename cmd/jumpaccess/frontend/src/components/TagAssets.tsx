import { useState } from 'react'
import { Minus, Pencil, Plus, Tags, Trash2, TriangleAlert } from 'lucide-react'
import type { Asset } from '../lib/backend'
import { tagApplies, tagIssue, tagKeywords, type SaveTagChange, type TagCatalog, type TagDefinition } from '../lib/tags'
import { TagChip } from './TagColor'
import { TagDefinitionForm, tagTypeNames } from './TagDefinitionForm'
import { useCopyText } from './useCopyText'

interface AssetTagProps {
  catalog: TagCatalog
  asset: Asset
}

interface SummaryProps extends AssetTagProps {
  terms?: string[]
  limit?: number
  onlyMatches?: boolean
}

export function TagSummary({ catalog, asset, terms = [], limit = 3, onlyMatches = false }: SummaryProps) {
  const records = catalog.records[asset.id.toLowerCase()]
  if (!records || (onlyMatches && !terms.length)) return null
  const needles = terms.map(term => term.toLowerCase())
  const items = catalog.definitions.flatMap(definition => {
    const values = records[definition.id]
    if (!values) return []
    const issue = tagIssue(definition, values, asset)
    return values.map(value => {
      const matched = needles.length > 0 && tagKeywords(definition, value).some(field => {
        const text = field.toLowerCase()
        return needles.some(term => text.includes(term))
      })
      return { definition, value, matched, issue }
    })
  }).filter(item => !onlyMatches || item.matched)
  if (!items.length) return null
  items.sort((a, b) => Number(b.matched) - Number(a.matched) || Number(!!b.issue) - Number(!!a.issue))
  const more = items.slice(limit)
  const abnormal = more.some(item => item.issue)
  return <span className="tag-summary">
    {items.slice(0, limit).map((item, index) => <TagChip key={index} {...item} standalone />)}
    {!!more.length && <span className={abnormal ? 'tag-more tag-error' : 'tag-more'}>
      {abnormal && <TriangleAlert aria-label="其余标签中包含异常值" />}+{more.length}
    </span>}
  </span>
}

interface AssetTagsProps extends AssetTagProps {
  profile: string
  organization: string
  onChange: SaveTagChange
  onManage: () => void
}

function ValueField({ definition, value, onChange }: {
  definition: TagDefinition
  value: string
  onChange: (value: string) => void
}) {
  const label = definition.name + ' 的值'
  if (definition.type === 'enum' || definition.type === 'boolean') {
    const options = definition.type === 'enum'
      ? definition.options.map(option => ({ value: option.name, label: option.name }))
      : [{ value: 'true', label: '是' }, { value: 'false', label: '否' }]
    return <select autoComplete="off" aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      <option value="">请选择</option>
      {value && !options.some(option => option.value === value) && <option disabled value={value}>{value}（异常）</option>}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  }
  return <input autoComplete="off" aria-label={label} spellCheck={false} value={value} onChange={event => onChange(event.target.value)} />
}

interface ValueEditorProps extends AssetTagsProps {
  definition: TagDefinition
  original?: string[]
  onClose: () => void
}

function ValueEditor({ asset, profile, organization, catalog, definition, original, onChange, onClose }: ValueEditorProps) {
  const [revision] = useState(catalog.revision)
  const [values, setValues] = useState(original || [''])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const stale = !busy && revision !== catalog.revision
  const inScope = tagApplies(definition, asset)
  const flag = definition.type === 'flag'
  const replacing = flag && original?.some(value => value !== '')
  function update(next: string[]) {
    setError('')
    setValues(next)
  }
  async function commit(action: 'set' | 'remove') {
    if (busy || stale) return
    const next = flag ? [''] : values
    if (action === 'set') {
      const problem = tagIssue(definition, next, asset)
      if (problem) return setError(problem)
    }
    setBusy(true)
    setError('')
    try {
      await onChange({
        action, revision, profile, organization, assetId: asset.id,
        ...(definition.id ? { tagId: definition.id } : { definition }),
        ...(action === 'set' ? { values: next } : {}),
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  return <form className="tag-values" autoComplete="off" onSubmit={event => { event.preventDefault(); void commit('set') }}>
    <fieldset disabled={busy}>
      {(!inScope || replacing) && <div className="tag-stack">
        {original?.map((value, i) => <TagChip key={i} definition={definition} value={value} issue="异常" />)}
      </div>}
      {!inScope ? <p className="tag-error">已超出适用范围，可移除标签或在标签管理中调整范围。</p>
        : flag ? <p className={replacing ? 'tag-error' : 'tag-help'}>{replacing ? '保存将清除原值，改为无值标记。' : '无值标记'}</p>
        : <>
          <p className="tag-help">{tagTypeNames[definition.type]} · {definition.multi ? '允许多值' : '单值'}</p>
          {values.map((value, index) => <div className="tag-value-row" key={index}>
            <ValueField definition={definition} value={value}
              onChange={text => update(values.map((old, i) => i === index ? text : old))} />
            {values.length > 1 && <button className="icon-button" type="button" aria-label={'移除第 ' + (index + 1) + ' 个值'}
              onClick={() => update(values.filter((_, i) => i !== index))}><Minus /></button>}
          </div>)}
          {definition.multi && <button className="button ghost small" type="button" onClick={() => update([...values, ''])}>
            <Plus />增加一个值
          </button>}
        </>}
      {(stale || error) && <p className="tag-error" role="alert">{stale ? '标签已更新，请取消后重新编辑。' : error}</p>}
      <div className="tag-actions">
        {original && <button type="button" disabled={stale} className="button ghost danger small" onClick={() => void commit('remove')}><Trash2 />移除</button>}
        <button type="button" className="button secondary small" onClick={onClose}>取消</button>
        {inScope && <button type="submit" disabled={stale} className="button primary small">保存</button>}
      </div>
    </fieldset>
  </form>
}

export function AssetTags(props: AssetTagsProps) {
  const { asset, catalog, onManage } = props
  const [editor, setEditor] = useState<'choose' | 'new' | TagDefinition>()
  const [selection, setSelection] = useState('')
  const copy = useCopyText()
  const records = catalog.records[asset.id.toLowerCase()] || {}
  const close = () => setEditor(undefined)
  if (editor === 'new') {
    return <TagDefinitionForm catalog={catalog} asset={asset} onCancel={close} onSubmit={setEditor} />
  }
  if (editor) {
    const available = catalog.definitions.filter(def => !records[def.id] && tagApplies(def, asset))
    const definition = editor === 'choose' ? available.find(def => def.id === selection) || available[0] : editor
    const original = definition && records[definition.id]
    return <section className="asset-tags">
      <div className="detail-section-heading">
        <h3>{editor === 'choose' ? '添加标签' : (original ? '编辑' : '添加') + editor.name}</h3>
      </div>
      {editor === 'choose' && <div className="tag-choose">
        {definition && <select autoComplete="off" aria-label="选择标签" value={definition.id} onChange={event => setSelection(event.target.value)}>
          {available.map(def => <option key={def.id} value={def.id}>{def.name}</option>)}
        </select>}
        <button type="button" className="button secondary small" onClick={() => setEditor('new')}><Plus />新建标签</button>
        {!definition && <button type="button" className="button ghost small" onClick={close}>取消</button>}
      </div>}
      {definition && <ValueEditor key={definition.id} {...props} definition={definition} original={original} onClose={close} />}
    </section>
  }

  const groups = catalog.definitions.filter(def => records[def.id])
  return <section className="asset-tags">
    <div className="detail-section-heading">
      <h3>标签</h3>
      <div className="tag-tools">
        <button type="button" className="icon-button" onClick={onManage} title="标签管理" aria-label="标签管理"><Tags /></button>
        <button type="button" className="button ghost small" aria-label="添加标签" onClick={() => {
          setSelection('')
          setEditor('choose')
        }}><Plus />添加</button>
      </div>
    </div>
    {!groups.length && <p className="tag-help">暂无标签</p>}
    {groups.map(definition => {
      const values = records[definition.id]
      const issue = tagIssue(definition, values, asset)
      return <div className="asset-tag" key={definition.id}>
        <span>{definition.type === 'flag' && !issue ? '标记' : definition.name}</span>
        <div>
          <div className="tag-stack">
            {values.map((value, i) => {
              const chip = <TagChip definition={definition} value={value} issue={issue} />
              return value
                ? <button type="button" className="tag-copy" key={i} aria-label={'复制' + value} onClick={() => void copy(value)}>{chip}</button>
                : <TagChip key={i} definition={definition} value={value} issue={issue} />
            })}
          </div>
          {issue && <div className="tag-error">{issue}</div>}
        </div>
        <button type="button" className="icon-button" title={'编辑' + definition.name} aria-label={'编辑' + definition.name}
          onClick={() => setEditor(definition)}><Pencil /></button>
      </div>
    })}
  </section>
}
