import type { Alias, Asset } from '../lib/backend'
import { tagSearchValues, type TagCatalog } from '../lib/tags'

// 与 Go 的查询规则保持一致。只在词首开启短语，短语内部用两个双引号表达一个。
export function parseAssetSearch(query: string) {
  const terms: string[] = []
  for (let i = 0; i < query.length;) {
    if (/\s/.test(query[i])) {
      i++
      continue
    }
    const start = i
    if (query[i] === '"') {
      i++
      let term = ''
      let closed = false
      while (i < query.length) {
        const char = query[i++]
        if (char === '"') {
          if (query[i] !== '"') {
            closed = true
            break
          }
          i++
        }
        term += char
      }
      if (i === query.length || /\s/.test(query[i])) {
        if (term) terms.push(term.toLowerCase())
        if (!closed) return { terms, openQuote: true }
        continue
      }
      i = start
    }
    while (i < query.length && !/\s/.test(query[i])) i++
    terms.push(query.slice(start, i).toLowerCase())
  }
  return { terms, openQuote: false }
}

interface AssetMatch {
  direct: boolean
  aliases: Alias[]
  exact: boolean
}

export function matchAsset(asset: Asset, terms: string[], catalog: TagCatalog): AssetMatch | null {
  if (!terms.length) return { direct: true, aliases: asset.aliases, exact: false }
  const fields = [asset.id, asset.name, asset.address].map(value => value.toLowerCase())
  const tags = tagSearchValues(catalog, asset.id).map(value => value.toLowerCase())
  const names = asset.aliases.map(alias => alias.name.toLowerCase())
  const all = [...fields, ...tags, ...names]
  const exact = terms.every(term => all.includes(term))
  const others = terms.filter(term => !fields.some(value => value.includes(term)))
  if (!others.length) return { direct: true, aliases: asset.aliases, exact }
  const required = others.filter(term => !tags.some(value => value.includes(term)))
  if (!required.every(term => names.some(name => name.includes(term)))) return null
  // 标签命中保留资产入口和同名别名。跨多个别名拼出命中时，不能代选绑定账号。
  const aliases = required.length
    ? asset.aliases.filter((_, index) => required.every(term => names[index].includes(term)))
    : asset.aliases.filter((_, index) => others.includes(names[index]))
  return { direct: !required.length || !aliases.length, aliases, exact }
}

export function searchAssets(assets: Asset[], terms: string[], catalog: TagCatalog, preferAlias = false): Asset[] {
  if (!terms.length) return assets
  const named: Asset[] = []
  const exact: Asset[] = []
  const partial: Asset[] = []
  for (const asset of assets) {
    const match = matchAsset(asset, terms, catalog)
    if (!match) continue
    if (!match.exact) partial.push(asset)
    else if (preferAlias && match.aliases.some(alias => terms.includes(alias.name.toLowerCase()))) named.push(asset)
    else exact.push(asset)
  }
  return [...named, ...exact, ...partial]
}
