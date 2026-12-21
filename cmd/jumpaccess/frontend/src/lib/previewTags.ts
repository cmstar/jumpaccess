import type { Asset } from './backend'
import { emptyTagCatalog, tagIssue, tagShowsName, type TagCatalog, type TagChange } from './tags'

function previewTagCatalog(): TagCatalog {
  return {
    revision: 1,
    definitions: [
      { id: 'env', name: '环境', type: 'enum', color: '#0C9D82', multi: false, scopes: [], options: [
        { id: 'prod', name: '生产', color: '' }, { id: 'test', name: '测试', color: '#F3822F' },
      ] },
      { id: 'usage', name: '用途', type: 'string', color: '#9952D8', multi: true, scopes: [], options: [] },
      { id: 'ip', name: '内网 IP', type: 'string', color: '#357CE9', multi: true, scopes: [], options: [] },
      { id: 'watch', name: '重点关注', type: 'flag', color: '#E4484F', multi: false, scopes: [], options: [] },
      { id: 'cpu', name: 'CPU 核数', type: 'number', color: '#798691', multi: false, scopes: ['category:host'], options: [] },
      { id: 'backup', name: '定期备份', type: 'boolean', color: '#0C9D82', multi: false, scopes: [], options: [] },
    ],
    records: {
      '7f3c91bd': { env: ['生产'], usage: ['Order API'], ip: ['10.0.0.8', '10.0.1.8'], watch: [''], cpu: ['8'] },
      'd92a2c14': { env: ['生产'], usage: ['订单数据库'], ip: ['10.0.0.9'], watch: [''], backup: ['true'] },
      '219e0b42': { env: ['生产'], usage: ['缓存'], ip: ['10.0.0.10'] },
      '5e1a08c7': { env: ['测试'], usage: ['自动构建'], cpu: ['16'] },
      'e2b71f03': { env: ['生产'], ip: ['10.0.2.8'] },
    },
  }
}

export function previewTags(assets: Asset[], seed: boolean) {
  let catalog = seed ? previewTagCatalog() : emptyTagCatalog()
  return {
    get catalog() { return catalog },
    async listTags() { return structuredClone(catalog) },
    async changeTag(change: TagChange) {
      if (change.revision !== catalog.revision) throw new Error('标签已更新，请重新加载后再试。')
      const next = structuredClone(catalog)
      next.revision++
      const { assetId, definition, action, values = [] } = change
      const id = definition?.id || change.tagId || 'tag-' + next.revision
      let def = next.definitions.find(item => item.id === id)
      if (definition) {
        const name = definition.name.trim()
        if (next.definitions.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) throw new Error('标签名称已存在。')
        const options = definition.options.map((option, index) => ({ ...option, id: option.id || id + '-' + next.revision + '-' + index }))
        if (def?.type === 'enum' && definition.type === 'enum') {
          const names = new Map(def.options.map(item => [item.name, options.find(option => option.id === item.id)?.name]))
          for (const group of Object.values(next.records)) {
            if (group[id]) group[id] = group[id].map(value => names.get(value) ?? value)
          }
        }
        const saved = { ...structuredClone(definition), options, id, name, showName: tagShowsName(definition) }
        if (def) Object.assign(def, saved)
        else next.definitions.push(saved)
        def = saved
      }
      if (!def) throw new Error('标签不存在。')
      if (action === 'set') {
        const asset = assets.find(item => item.id === assetId)
        if (!asset) throw new Error('资产不存在。')
        const issue = tagIssue(def, values, asset)
        if (issue) throw new Error(issue)
        next.records[asset.id] = { ...next.records[asset.id], [id]: [...values] }
      }
      if (action === 'delete' || action === 'remove') {
        if (action === 'delete') next.definitions = next.definitions.filter(item => item.id !== id)
        for (const [key, group] of Object.entries(next.records)) {
          if (action === 'remove' && key !== assetId) continue
          delete group[id]
          if (!Object.keys(group).length) delete next.records[key]
        }
      }
      catalog = next
      return structuredClone(catalog)
    },
  }
}
