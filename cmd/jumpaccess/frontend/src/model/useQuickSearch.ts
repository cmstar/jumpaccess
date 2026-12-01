import { useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react'
import type { Alias, Asset, AssetDetail, Backend } from '../lib/backend'

const limit = 20
const allOrganizations = '00000000-0000-0000-0000-000000000000'
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export function filterQuickAssets(assets: Asset[], query: string): Asset[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return assets.slice(0, limit)
  const matches = assets.filter(asset => [asset.id, asset.name, asset.address, ...asset.aliases.map(alias => alias.name)]
    .some(value => value.toLowerCase().includes(needle)))
  // 完整别名优先，避免刚补查的唯一目标被前 20 条模糊结果挡住。
  const exact = (asset: Asset) => asset.aliases.some(alias => alias.name.toLowerCase() === needle)
  return matches.sort((a, b) => Number(exact(b)) - Number(exact(a))).slice(0, limit)
}

interface SearchOptions {
  backend: Backend
  profile: string
  organization: string
  site?: string
  generation: number
  enabled: boolean
  query: string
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
  return { targets, updated, hasMatches: matches.length > 0 }
}

export function useQuickSearch({ backend, profile, organization, site, generation, enabled, query, loaded, setLoaded, setDetails, setResults, onError }: SearchOptions) {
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
    const needle = query.trim().toLowerCase()

    async function search() {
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
      const { targets, updated, hasMatches } = matchAliasTargets(aliases, known, needle, organization)
      const requests = Array.from(targets, ([key, target]) => {
        let request = session.pending.get(key)
        if (!request) {
          request = backend.getAsset({ profile, ...target })
            .finally(() => session.pending.delete(key))
          session.pending.set(key, request)
        }
        return request
      })
      const textSearch = known.length ? [] : backend.quickSearch({
        profile, organization, query: query.trim(), limit, ...(hasMatches ? { skipAliasLookup: true } : {}),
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
      if (details.length || updated.size) {
        setLoaded(current => {
          const merged = new Map(current.map(item => [item.id, item]))
          for (const asset of [...remote, ...updated.values(), ...details]) merged.set(asset.id, asset)
          return Array.from(merged.values())
        })
      }
    }

    const timer = window.setTimeout(() => { void search().catch(reason => { if (!cancelled) onError(reason) }) }, 160)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [backend, enabled, hasLoaded, organization, profile, query, session, setDetails, setLoaded, setResults, onError])
}
