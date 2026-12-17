import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, apiFetch, ApiError } from '../../lib/api'
import { readCms } from '../../lib/cmsRead'
import { Button, EmptyState, ErrorNotice, Spinner, Tabs, type TabItem } from '../../components/ui'
import { ConsolePageHeader } from '../../components/console/ConsolePageHeader'
import { CrudSection } from '../../components/console/CrudSection'
import { AnnotationStatsTab } from '../../components/console/AnnotationStatsTab'
import { PortalMenuTab } from '../../components/console/PortalMenuTab'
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
  { key: 'menu', label: '导航菜单' },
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
  const [data, setData] = useState<PortalPayload | null>(() => api.recent?.('/admin/portal') ?? null)
  const [kinds, setKinds] = useState<{ kind: string; label: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [tab, setTab] = useState(TABS[0].key)

  const [retrying, setRetrying] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const load = useCallback(async () => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setLoading(true)
    setError(null)
    setRetrying(false)
    try {
      const portal = await readCms(signal, () => setRetrying(true))
      if (!signal.aborted) setData(portal)
    } catch (err) {
      if (signal.aborted) return
      if (err instanceof ApiError && [401, 403].includes(err.status)) setData(null)
      setError(err)
    } finally {
      if (!signal.aborted) {
        setLoading(false)
        setRetrying(false)
      }
    }
  }, [])

  useEffect(() => {
    void load()
    const caps = new AbortController()
    void apiFetch<Capabilities>('/capabilities', { signal: caps.signal })
      .then(value => { if (!caps.signal.aborted) setKinds(value.kinds ?? []) })
      .catch(() => { /* Optional choices must not block access to site settings. */ })
    return () => {
      pending.current?.abort()
      caps.abort()
    }
  }, [load])

  const tabItems = useMemo<TabItem[]>(() => {
    const raw = data?.raw
    const counts: Record<string, number | undefined> = raw
      ? {
          menu: raw.settings.nav?.length,
          settings: Object.keys(raw.settings).filter(key => key !== 'nav').length,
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
      case 'menu':
        return <PortalMenuTab key={JSON.stringify(raw.settings.nav)} initial={raw.settings.nav || []} onChanged={load} />
      case 'settings':
        return <PortalSettingsTab settings={raw.settings} onChanged={load} />
      case 'sections':
        return <CrudSection key="sections" {...sectionsTab(raw)} onChanged={load} />
      case 'stats':
        return <CrudSection key="stats" {...statsTab(raw)} onChanged={load} />
      case 'organs':
        return (
          <div className="space-y-4">
            <CrudSection key="organs" {...organsTab(raw)} onChanged={load} />
            <CrudSection key="cancer-types" {...cancerTypesTab(raw, ctx)} onChanged={load} />
          </div>
        )
      case 'annotation-stats':
        return (
          <AnnotationStatsTab organs={raw.organs} stats={raw.annotation_stats} onChanged={load} />
        )
      case 'annotation-categories':
        return <CrudSection key="annotation-categories" {...annotationCategoriesTab(raw, ctx)} onChanged={load} />
      case 'models':
        return <CrudSection key="models" {...showcaseModelsTab(raw, ctx)} onChanged={load} />
      case 'demo-slides':
        return <CrudSection key="demo-slides" {...demoSlidesTab(raw, ctx)} onChanged={load} />
      case 'steps':
        return <CrudSection key="steps" {...stepsTab(raw)} onChanged={load} />
      default:
        return null
    }
  }

  return (
    <div className="space-y-5">
      <ConsolePageHeader title={t("门户内容")}>
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          icon={<RefreshCw className="h-4 w-4" />}
          onClick={() => void load()}
        >
          {t("刷新")}</Button>
      </ConsolePageHeader>

      <Tabs items={tabItems} value={tab} onChange={setTab} />

      {t(error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null)}

      {retrying && <p role="status" className="text-sm text-ink-500">{t('正在重新连接门户服务…')}</p>}
      {error && data ? <p role="status" className="text-sm text-ink-500">
        {t('当前显示上次读取的内容，刷新成功后可继续编辑。')}
      </p> : null}
      {t(loading && !data ? (
        <Spinner label={t("正在加载门户内容")} />
      ) : data ? (
        <fieldset className="min-w-0" disabled={loading || !!error}>{renderTab()}</fieldset>
      ) : error ? null : (
        <EmptyState title={t("暂无门户内容")} description={t("未能读取 /admin/portal，请稍后重试。")} />
      ))}
    </div>
  )
}
