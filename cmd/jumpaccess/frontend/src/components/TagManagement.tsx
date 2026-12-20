import { useMemo, useState } from 'react'
import { ChevronRight, Plus, Tags, Trash2 } from 'lucide-react'
import type { SaveTagChange, TagCatalog, TagChange } from '../lib/tags'
import { PageHeading } from './PageHeading'
import { MCPConfirm } from './MCPConfirm'
import { Swatch } from './TagColor'
import { TagDefinitionForm, tagTypeNames } from './TagDefinitionForm'

interface TagManagementProps {
  catalog: TagCatalog
  hidden?: boolean
  onChange: SaveTagChange
}

function usageByTag(catalog: TagCatalog) {
  const result = new Map<string, { assets: number; values: number }>()
  for (const record of Object.values(catalog.records)) {
    for (const [id, values] of Object.entries(record)) {
      const count = result.get(id) || { assets: 0, values: 0 }
      count.assets++
      count.values += values.length
      result.set(id, count)
    }
  }
  return result
}

export function TagManagement({ catalog, hidden, onChange }: TagManagementProps) {
  const [selected, setSelected] = useState<string>()
  const [editing, setEditing] = useState(0)
  const [deleting, setDeleting] = useState<TagChange>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const usage = useMemo(() => usageByTag(catalog), [catalog])
  const current = selected === '' ? undefined : catalog.definitions.find(tag => tag.id === selected) || catalog.definitions[0]
  const count = current && usage.get(current.id)
  function select(id?: string, message = '') {
    setSelected(id)
    setEditing(value => value + 1)
    setError('')
    setStatus(message)
    setDeleting(undefined)
  }
  async function commit(change: TagChange) {
    if (busy) return
    setBusy(true)
    setError('')
    setDeleting(undefined)
    try {
      const updated = await onChange(change)
      const saved = updated.definitions.find(item => item.name === change.definition?.name)
      select(saved?.id, change.action === 'delete' ? '已删除' : '已保存')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return <section hidden={hidden} className="full-pane tag-management">
    <PageHeading title="标签管理" eyebrow="本地标签" icon={Tags}>
      <div className="settings-content">
        <button type="button" className="button primary" disabled={busy || !current} onClick={() => select('')}><Plus />新建标签</button>
      </div>
    </PageHeading>
    <div className="tag-layout">
      <nav aria-label="标签列表" className="tag-directory">
        <div className="tag-heading">全部标签<span>{catalog.definitions.length}</span></div>
        {catalog.definitions.map(def => <button type="button" key={def.id} disabled={busy} aria-label={'管理' + def.name}
          aria-pressed={def.id === current?.id} onClick={() => { if (def.id !== current?.id) select(def.id) }}>
          <Swatch color={def.color} />
          <span>{def.name}
            <small>{tagTypeNames[def.type]}{def.multi ? ' · 多值' : ''} · {usage.get(def.id)?.assets || 0} 台</small>
          </span>
          {def.id === current?.id && <ChevronRight />}
        </button>)}
      </nav>
      <div className="settings-content">
        <TagDefinitionForm key={[editing, current?.id].join(':')} catalog={catalog} initial={current}
          busy={busy} error={error} status={status} onCancel={() => select(current?.id)}
          onSubmit={definition => void commit({ revision: catalog.revision, action: 'save', definition })}>
          {current && <button className="button ghost danger" type="button"
            onClick={() => setDeleting({ revision: catalog.revision, action: 'delete', tagId: current.id })}>
            <Trash2 />删除标签
          </button>}
        </TagDefinitionForm>
      </div>
    </div>
    {deleting && current && deleting.tagId === current.id && deleting.revision === catalog.revision && !hidden &&
      <MCPConfirm title="删除标签" action="确认删除"
        description={'删除「' + current.name + '」将清除本机全部 Profile 中 ' + (count?.assets || 0) + ' 台资产上的 ' + (count?.values || 0) + ' 条标签记录及其值。此操作无法撤销。'}
        onCancel={() => setDeleting(undefined)} onConfirm={() => void commit(deleting)} />}
  </section>
}
