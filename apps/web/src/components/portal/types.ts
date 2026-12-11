import { apiUrl } from '../../lib/api'

/**
 * 门户首页（GET /portal）数据类型与通用工具。
 * 字段与后端 app/services/portal.py 的 portal_payload 保持一致；可空字段一律按缺失兜底处理。
 */

export interface PortalCta {
  label?: string | null
  href?: string | null
}

export interface PortalHero {
  eyebrow?: string | null
  title?: string | null
  subtitle?: string | null
  cta_primary?: PortalCta | string | null
  cta_secondary?: PortalCta | string | null
  note?: string | null
}

export interface PortalBrand {
  name_zh?: string | null
  name_en?: string | null
  tagline?: string | null
  status_text?: string | null
}

export interface PortalSettings {
  brand?: PortalBrand
  nav?: { label: string; href: string }[]
  hero?: PortalHero
  footer?: Record<string, string | null | undefined>
}

export interface PortalSection {
  key: string
  title?: string | null
  subtitle?: string | null
  body?: string | null
  cta_label?: string | null
  cta_href?: string | null
  order?: number
  config?: Record<string, unknown> | null
}

export interface PortalStat {
  label: string
  value: string
  unit?: string | null
  note?: string | null
  order?: number
}

export interface PortalCancerType {
  id: string
  code: string
  name_zh: string
  name_en?: string | null
  cohort?: string | null
  is_private?: boolean
}

export interface PortalOrgan {
  id: string
  code: string
  name_zh: string
  name_en?: string | null
  description?: string | null
  instances: number
  percent?: number
  categories?: number
  as_of?: string | null
  cancer_types?: PortalCancerType[]
}

export interface PortalAnnotationCategory {
  id: string
  organ_id?: string | null
  name: string
  name_en?: string | null
  instances: number
  color?: string | null
}

export interface PortalShowcaseModel {
  key: string
  title: string
  subtitle?: string | null
  badge?: string | null
  description?: string | null
  kind?: string | null
  legend?: unknown
  order?: number
}

export interface PortalDemoSlide {
  slide_id: string
  result_kinds?: string[]
  title?: string | null
  description?: string | null
  organ_code?: string | null
  name?: string | null
  width?: number | null
  height?: number | null
  mpp_x?: number | null
  mpp_y?: number | null
  objective_power?: number | null
  tags?: string[] | null
}

export interface PortalStep {
  no: string
  title: string
  description?: string | null
  order?: number
}

export interface PortalPayload {
  settings?: PortalSettings
  sections?: PortalSection[]
  stats?: PortalStat[]
  organs?: PortalOrgan[]
  total_instances?: number
  cancer_type_count?: number
  annotation_categories?: PortalAnnotationCategory[]
  showcase_models?: PortalShowcaseModel[]
  demo_slides?: PortalDemoSlide[]
  steps?: PortalStep[]
}

/** 图表配色：取自设计令牌（松绿 / 珊瑚 / 青 / 墨绿 / 沙），不使用第三方图表库。 */
export const CHART_COLORS = [
  '#166659',
  '#20B8AE',
  '#D9603F',
  '#3D5A52',
  '#93A6A0',
  '#0F4E43',
  '#C4BEAA',
  '#1F7F6E',
  '#B07A3C',
  '#6B827B',
]

export function pickColor(index: number, color?: string | null): string {
  return color || CHART_COLORS[index % CHART_COLORS.length]
}

/** 千分位数字；缺失时显示占位破折号。 */
export function formatCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || Number.isNaN(value)) return '—'
  return value.toLocaleString('en-US')
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (typeof value !== 'number' || Number.isNaN(value)) return '—'
  return `${value.toFixed(digits)}%`
}

export function formatMicron(value: number | null | undefined): string {
  if (typeof value !== 'number' || Number.isNaN(value)) return '—'
  return `${value} µm/px`
}

export function findSection(payload: PortalPayload | null | undefined, key: string): PortalSection | undefined {
  return payload?.sections?.find((section) => section.key === key)
}

/** CTA 可能是字符串（仅文案）或 {label, href}；统一成两者。 */
export function resolveCta(
  cta: PortalCta | string | null | undefined,
  fallbackLabel: string,
  fallbackHref: string,
): { label: string; href: string } {
  if (typeof cta === 'string') return { label: cta || fallbackLabel, href: fallbackHref }
  return {
    label: cta?.label || fallbackLabel,
    href: cta?.href || fallbackHref,
  }
}

/** demo_slides 的缩略图地址（公开接口，无需令牌）。 */
export function slideThumbnailUrl(slideId: string): string {
  return apiUrl(`/portal/demo/slides/${encodeURIComponent(slideId)}/thumbnail`)
}
