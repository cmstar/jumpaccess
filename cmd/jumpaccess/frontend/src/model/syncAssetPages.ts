import type { Asset, AssetPage, Backend } from '../lib/backend'

export async function syncAssetPages(
  backend: Backend, request: Parameters<Backend['listAssets']>[0],
  visited: ReadonlyMap<string, Set<number>>, cachedIDs: Set<string>, signal: AbortSignal,
) {
  const assets = new Map<string, Asset>()
  const history = new Map<string, Set<number>>()
  const currentPages = new Map<number, AssetPage>()
  async function load(search: string, offset: number) {
    signal.throwIfAborted()
    const page = await backend.listAssets({ ...request, search, offset })
    for (const asset of page.results) assets.set(asset.id, asset)
    if (search === request.search) currentPages.set(offset, page)
    const offsets = history.get(search) ?? new Set<number>()
    if (!offset || offset < page.count) offsets.add(offset)
    history.set(search, offsets)
    return page
  }
  for (const [search, offsets] of visited) {
    for (const offset of offsets) {
      if (search !== request.search || offset !== request.offset) await load(search, offset)
    }
  }
  let visible = await load(request.search, request.offset)
  while (visible.offset > 0 && visible.offset >= visible.count) {
    const last = Math.floor(Math.max(0, visible.count - 1) / request.limit) * request.limit
    visible = currentPages.get(last) ?? await load(request.search, last)
  }
  const missing = [...cachedIDs].filter(id => !assets.has(id))
  signal.throwIfAborted()
  if (missing.length) {
    const accessible = await backend.listAssetsByIDs(request.profile, request.organization, missing)
    for (const asset of accessible) assets.set(asset.id, asset)
  }
  const removed = new Set(missing.filter(id => !assets.has(id)))
  return { visible, assets, removed, history }
}
