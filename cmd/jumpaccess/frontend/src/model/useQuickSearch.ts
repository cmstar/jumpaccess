import { useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react'
import type { Alias, Asset, AssetDetail, Backend } from '../lib/backend'
import { tagSearchValues, type TagCatalog } from '../lib/tags'
import { searchAssets } from './assetSearch'

const limit = 20
const allOrganizations = '00000000-0000-0000-0000-000000000000'
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export function filterQuickAssets(assets: Asset[], terms: string[], catalog: TagCatalog): Asset[] {
  return searchAssets(assets, terms, catalog, true).slice(0, limit)
}

interface SearchOptions {
  backend: Backend
  profile: string
  organization: string
  site?: string
  generation: number
  enabled: boolean
  query: string
  terms: string[]
  catalog: TagCatalog
  loaded: Asset[]
  setLoaded: Dispatch<SetStateAction<Asset[]>>
  setDetails: Dispatch<SetStateAction<Record<string, AssetDetail>>>
  setResults: Dispatch<SetStateAction<Asset[]>>
  onError: (reason: unknown) => void
}

function matchAliasTargets(aliases: Alias[], loaded: Asset[], needle: string, organization: string) {
  const matches = aliases.filter(alias => alias.name.toLowerCase().includes(needle))
    .sort((a, b) => Number(b.name.toLowerCase() === needle) - Number(a.name.toLowerCase() === needle))
  const targets = new Map<string, { asset: string; organization: string }>()
  const updated = new Map<string, Asset>()
  const byReference = new Map<string, Asset>()
  const selected = new Set<string>()

  function target(alias: Alias) {
    const scope = organization === allOrganizations ? alias.organization || organization : organization
    // UUID 在站点内唯一。按名称或地址配置的别名仍需要在其绑定组织中解析。
    const key = uuid.test(alias.asset) ? alias.asset.toLowerCase() : JSON.stringify([scope, alias.asset])
    return { scope, key }
  }

  for (const asset of loaded) {
    byReference.set(asset.id.toLowerCase(), asset)
    for (const alias of asset.aliases) byReference.set(target(alias).key, asset)
  }
  for (const alias of matches) {
    const { scope, key } = target(alias)
    if (!selected.has(key) && selected.size >= limit) continue
    selected.add(key)
    const asset = byReference.get(key) ?? byReference.get(alias.asset.toLowerCase())
    if (!asset) {
      if (!targets.has(key)) targets.set(key, { asset: alias.asset, organization: scope })
      continue
    }
    const current = updated.get(asset.id) ?? asset
    const binding = current.aliases.find(item => item.name === alias.name)
    if (!binding || binding.account !== alias.account || binding.asset !== alias.asset || binding.organization !== alias.organization) {
      updated.set(asset.id, { ...current, aliases: [...current.aliases.filter(item => item.name !== alias.name), alias] })
    }
  }
  return { targets, updated }
}

export function useQuickSearch({ backend, profile, organization, site, generation, enabled, query, terms, catalog, loaded, setLoaded, setDetails, setResults, onError }: SearchOptions) {
  // 打开窗口时重新读取本地配置，输入变化时共享仍在途的同一目标查询。
  const session = useMemo(() => ({
    aliases: undefined as Promise<Alias[]> | undefined,
    pending: new Map<string, Promise<AssetDetail>>(),
  }), [backend, enabled, profile, organization, site, generation])
  const loadedRef = useRef(loaded)
  loadedRef.current = loaded
  const hasLoaded = loaded.length > 0
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const needle = terms[0] ?? ''
    const combined = terms.length > 1 || /\s/.test(needle)

    async function search() {
      // 多词可分布在资产、别名和不同标签上，由后端合并后再截取前 20 台。
      if (combined) {
        const remote = await backend.quickSearch({ profile, organization, query, limit })
        if (cancelled) return
        if (!loadedRef.current.length) setResults(remote)
        else if (remote.length) setLoaded(current => [...new Map([...current, ...remote].map(asset => [asset.id, asset])).values()])
        return
      }
      let aliases: Alias[] = []
      if (needle) {
        session.aliases ??= backend.listAliases(profile, organization).catch(reason => {
          session.aliases = undefined
          throw reason
        })
        aliases = await session.aliases
        if (cancelled) return
      }
      const known = loadedRef.current
      if (!needle && known.length) return
      const { targets, updated } = matchAliasTargets(aliases, known, needle, organization)
      const requests = Array.from(targets, ([key, target]) => {
        let request = session.pending.get(key)
        if (!request) {
          request = backend.getAsset({ profile, ...target })
            .finally(() => session.pending.delete(key))
          session.pending.set(key, request)
        }
        return request
      })
      // 当前站点的授权列表由 Go 后端核对。不能把全局标签记录里的 UUID 发给该站点。
      const loadedIDs = new Set(known.map(asset => asset.id.toLowerCase()))
      const missingTags = known.length && needle && Object.keys(catalog.records).some(id =>
        !loadedIDs.has(id) && tagSearchValues(catalog, id).some(value => value.toLowerCase().includes(needle)),
      )
      const textSearch = known.length && !missingTags ? [] : backend.quickSearch({
        profile, organization, query: query.trim(), limit,
      }).catch(reason => {
        if (!cancelled) onError(reason)
        return []
      })
      const [resolved, remote] = await Promise.all([Promise.allSettled(requests), textSearch])
      if (cancelled) return
      const details: AssetDetail[] = []
      for (const result of resolved) {
        if (result.status === 'fulfilled') details.push(result.value)
        else onError(result.reason)
      }
      if (!known.length) setResults(remote)
      if (details.length) setDetails(current => ({ ...current, ...Object.fromEntries(details.map(item => [item.id, item])) }))
      if (details.length || updated.size || (known.length && remote.length)) {
        setLoaded(current => {
          const merged = new Map(current.map(item => [item.id, item]))
          for (const asset of [...remote, ...updated.values(), ...details]) merged.set(asset.id, asset)
          return Array.from(merged.values())
        })
      }
    }

    const timer = window.setTimeout(() => { void search().catch(reason => { if (!cancelled) onError(reason) }) }, 160)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [backend, enabled, hasLoaded, organization, profile, query, terms, catalog, session, setDetails, setLoaded, setResults, onError])
}
