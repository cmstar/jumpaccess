// 标签的适用范围和产品图标回退共用同一份资产分类。
export const assetTypeGroups = [
  ['host', '主机', ['Linux', 'Windows', 'Unix']],
  ['database', '数据库', ['MySQL', 'MariaDB', 'PostgreSQL', 'Oracle', 'SQLServer', 'Redis', 'MongoDB', 'ClickHouse', 'Dameng', 'DB2']],
  ['device', '网络设备', ['Cisco', 'Huawei', 'H3C', 'General']],
  ['cloud', '云服务', ['K8s', 'Kubernetes', 'VMware', 'vSphere']],
  ['web', 'Web', ['Website']],
  ['ds', '目录服务', ['LDAP', 'ActiveDirectory']],
  ['gpt', 'GPT', ['ChatGPT']],
] as const

export const categoryByType = new Map<string, string>()
for (const [category, , types] of assetTypeGroups) {
  for (const type of types) categoryByType.set(type.toLowerCase(), category)
}
