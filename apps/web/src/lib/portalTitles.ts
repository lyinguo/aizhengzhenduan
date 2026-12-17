// Both the editor and homepage should show the same title for legacy records.
export function portalTitle(key: 'coverage' | 'annotations', value?: string | null) {
  if (key === 'coverage') return value && value !== '看见覆盖，也看见积累' ? value : '器官、癌种与可浏览切片'
  return value && value !== '有效标注实例' ? value : '标注实例分布（配置统计）'
}
