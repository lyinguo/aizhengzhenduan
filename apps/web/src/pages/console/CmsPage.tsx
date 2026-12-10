import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api } from '../../lib/api'
import { Button, EmptyState, ErrorNotice, Spinner, Tabs, type TabItem } from '../../components/ui'
import { CrudSection } from '../../components/console/CrudSection'
import { AnnotationStatsTab } from '../../components/console/AnnotationStatsTab'
import { PortalSettingsTab } from '../../components/console/PortalSettingsTab'
import {
  annotationCategoriesTab,
  cancerTypesTab,
  demoSlidesTab,
  organsTab,
  sectionsTab,
  showcaseModelsTab,
  statsTab,
  stepsTab,
  type CmsContext,
} from '../../components/console/cmsConfig'
import type { Capabilities, PortalPayload } from '../../components/console/types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const TABS = [
  { key: 'settings', label: '站点设置' },
  { key: 'sections', label: '区块' },
  { key: 'stats', label: '统计卡' },
  { key: 'organs', label: '器官与癌种' },
  { key: 'annotation-stats', label: '标注统计' },
  { key: 'annotation-categories', label: '标注类别' },
  { key: 'models', label: '模型展示' },
  { key: 'demo-slides', label: '演示切片' },
  { key: 'steps', label: '流程步骤' },
]

export default function CmsPage() {
  useI18n()
  const [data, setData] = useState<PortalPayload | null>(null)
  const [kinds, setKinds] = useState<{ kind: string; label: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [tab, setTab] = useState(TABS[0].key)

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const [portal, caps] = await Promise.all([
        api.get<PortalPayload>('/admin/portal'),
        api.get<Capabilities>('/capabilities').catch(() => null),
      ])
      setData(portal)
      setKinds(caps?.kinds ?? [])
      setError(null)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const refresh = useCallback(() => load(true), [load])

  const tabItems = useMemo<TabItem[]>(() => {
    const raw = data?.raw
    const counts: Record<string, number | undefined> = raw
      ? {
          settings: Object.keys(raw.settings ?? {}).length,
          sections: raw.sections.length,
          stats: raw.stats.length,
          organs: raw.organs.length + raw.cancer_types.length,
          'annotation-stats': raw.organs.length,
          'annotation-categories': raw.annotation_categories.length,
          models: raw.showcase_models.length,
          'demo-slides': raw.demo_slides.length,
          steps: raw.steps.length,
        }
      : {}
    return TABS.map((item) => ({ ...item, badge: counts[item.key] }))
  }, [data])

  const renderTab = () => {
    if (!data) return null
    const raw = data.raw
    const ctx: CmsContext = { organs: raw.organs, slides: raw.available_slides ?? [], kinds }

    switch (tab) {
      case 'settings':
        return <PortalSettingsTab onChanged={refresh} />
      case 'sections':
        return <CrudSection key="sections" {...sectionsTab(raw)} onChanged={refresh} />
      case 'stats':
        return <CrudSection key="stats" {...statsTab(raw)} onChanged={refresh} />
      case 'organs':
        return (
          <div className="space-y-4">
            <CrudSection key="organs" {...organsTab(raw)} onChanged={refresh} />
            <CrudSection key="cancer-types" {...cancerTypesTab(raw, ctx)} onChanged={refresh} />
          </div>
        )
      case 'annotation-stats':
        return (
          <AnnotationStatsTab organs={raw.organs} stats={raw.annotation_stats} onChanged={refresh} />
        )
      case 'annotation-categories':
        return <CrudSection key="annotation-categories" {...annotationCategoriesTab(raw, ctx)} onChanged={refresh} />
      case 'models':
        return <CrudSection key="models" {...showcaseModelsTab(raw, ctx)} onChanged={refresh} />
      case 'demo-slides':
        return <CrudSection key="demo-slides" {...demoSlidesTab(raw, ctx)} onChanged={refresh} />
      case 'steps':
        return <CrudSection key="steps" {...stepsTab(raw)} onChanged={refresh} />
      default:
        return null
    }
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-pine-600">{t("门户内容")}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">{t("门户内容管理")}</h1>
          <p className="mt-1 text-sm text-ink-400">
            {t("管理前端门户的全部内容：站点设置、区块、统计卡、器官与癌种、标注、模型展示、演示切片与流程步骤。")}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          icon={<RefreshCw className="h-4 w-4" />}
          onClick={() => void load(true)}
        >
          {t("刷新")}</Button>
      </header>

      <Tabs items={tabItems} value={tab} onChange={setTab} />

      {t(error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null)}

      {t(loading && !data ? (
        <Spinner label={t("正在加载门户内容")} />
      ) : data ? (
        renderTab()
      ) : error ? null : (
        <EmptyState title={t("暂无门户内容")} description={t("未能读取 /admin/portal，请稍后重试。")} />
      ))}
    </div>
  )
}
