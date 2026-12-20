import { useState } from 'react'
import { Bot, Box, Cloud, Contact, Database, Globe, Network, Server, type LucideIcon } from 'lucide-react'
import type { Asset } from '../lib/backend'
import { categoryByType } from '../model/assetTypes'

type AssetType = Pick<Asset, 'type' | 'category' | 'typeValue' | 'categoryValue'>

// 只从构建时打包的本地图标中选择，服务端类型名不直接用作图片地址。
const productIcons = import.meta.glob<string>('../assets/asset-icons/*.svg', {
  eager: true, import: 'default', query: '?url&no-inline',
})
const aliases = new Map([
  ['unix', 'linux'], ['windows_ad', 'windows'], ['activedirectory', 'windows'],
  ['k8s', 'kubernetes'], ['postgres', 'postgresql'], ['mssql', 'sqlserver'],
])
const categoryIcons: Record<string, LucideIcon> = {
  host: Server, device: Network, database: Database, cloud: Cloud,
  web: Globe, ds: Contact, directoryservice: Contact, gpt: Bot,
}

export function AssetIcon({ asset, decorative = false }: { asset: AssetType; decorative?: boolean }) {
  const [failed, setFailed] = useState<string>()
  const type = (asset.typeValue || asset.type).trim().toLowerCase()
  const product = aliases.get(type) ?? type
  const src = productIcons[`../assets/asset-icons/${product}.svg`]
  const label = `${asset.type || asset.category || '未知类型'} 资产`
  if (src && failed !== src) {
    return <img className="asset-product-icon" data-product={product} src={src} draggable={false}
      alt={decorative ? '' : label} aria-hidden={decorative || undefined} onError={() => setFailed(src)} />
  }

  // 适用范围的单个类型没有服务端类别，可从内置分类推断。
  const category = (asset.categoryValue || asset.category).trim().toLowerCase()
  const fallback = Object.hasOwn(categoryIcons, category) ? category : categoryByType.get(type) ?? categoryByType.get(product)
  const Icon = fallback ? categoryIcons[fallback] : Box
  if (decorative) return <Icon aria-hidden="true" />
  return <Icon role="img" aria-label={label} />
}
