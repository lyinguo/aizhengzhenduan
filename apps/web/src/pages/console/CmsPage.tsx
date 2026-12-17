import { useCallback, useEffect, useRef, useState } from 'react'
import { ChartColumn, Menu, PanelTop, RefreshCw, Scan, Settings2 } from 'lucide-react'
import { api, apiFetch, ApiError } from '../../lib/api'
import { readCms } from '../../lib/cmsRead'
import { Button, EmptyState, ErrorNotice, Spinner, Tabs } from '../../components/ui'
import { ConsolePageHeader } from '../../components/console/ConsolePageHeader'
import { CrudSection } from '../../components/console/CrudSection'
import { AnnotationStatsTab } from '../../components/console/AnnotationStatsTab'
import { OverviewText, PortalText, PublishedExamples } from '../../components/console/PortalContent'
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


const GROUPS = [
  { key: 'menu', label: '顶部菜单', hint: '改名称、顺序和跳转位置', icon: Menu },
  { key: 'identity', label: '名称与页脚', hint: '改门户名称和版权信息', icon: PanelTop },
  { key: 'data', label: '数据概况', hint: '改器官、癌种和标注统计', icon: ChartColumn },
  { key: 'examples', label: '演示内容', hint: '查看公开切片和模型结果', icon: Scan },
]
const OVERVIEW = [
  { key: 'organs', label: '器官与癌种' },
  { key: 'annotation-stats', label: '标注统计' },
  { key: 'annotation-categories', label: '标注类别' },
  { key: 'copy', label: '栏目文字' },
]
const ADVANCED = [
  { key: 'settings', label: '站点设置' },
  { key: 'sections', label: '区块' },
  { key: 'models', label: '模型说明' },
  { key: 'stats', label: '旧版统计卡' },
  { key: 'steps', label: '旧版流程步骤' },
]

export default function CmsPage() {
  useI18n()
  const [data, setData] = useState<PortalPayload | null>(() => api.recent?.('/admin/portal') ?? null)
  const [kinds, setKinds] = useState<{ kind: string; label: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [group, setGroup] = useState('menu')
  const [tab, setTab] = useState('')
  const [showCandidates, setShowCandidates] = useState(false)
  const [revision, setRevision] = useState(0)
  const dirty = useRef(new Set<string>())
  const active = tab || group
  function markDirty(key: string, changed: boolean) {
    if (changed) dirty.current.add(key)
    else dirty.current.delete(key)
  }
  function discard() {
    if (dirty.current.size && !window.confirm(t('尚有未保存的修改，确定放弃吗？'))) return false
    dirty.current.clear()
    return true
  }
  function open(next: string, child = '') {
    if ((group === next && (!child || child === tab)) || !discard()) return
    setShowCandidates(false)
    setGroup(next)
    setTab(child || (next === 'data' ? OVERVIEW[0].key : next === 'advanced' ? ADVANCED[0].key : ''))
  }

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
    return () => pending.current?.abort()
  }, [load])

  useEffect(() => {
    if (active !== 'models') return
    const caps = new AbortController()
    void apiFetch<Capabilities>('/capabilities', { signal: caps.signal })
      .then(value => { if (!caps.signal.aborted) setKinds(value.kinds ?? []) })
      .catch(() => { /* Optional choices must not block access to site settings. */ })
    return () => caps.abort()
  }, [active])

  async function publish() {
    try {
      const timestamp = String(Date.now())
      localStorage.setItem('portal-menu-updated', timestamp)
      if (active === 'examples' || active === 'settings') localStorage.setItem('portal-examples-updated', timestamp)
    } catch { /* Private browsing. */ }
    await load()
  }
  function refresh() {
    if (!discard()) return
    setRevision(n => n + 1)
    void load()
  }

  const renderTab = () => {
    if (!data) return null
    const raw = data.raw
    const ctx: CmsContext = { organs: raw.organs, slides: raw.available_slides ?? [], kinds }

    switch (active) {
      case 'menu':
        return <PortalMenuTab key={JSON.stringify(raw.settings.nav)} onDirty={value => markDirty("menu", value)} initial={raw.settings.nav || []} onChanged={publish} />
      case 'identity':
        return <PortalText raw={raw} onChanged={publish} onDirty={markDirty} />
      case 'copy':
        return <OverviewText raw={raw} onChanged={publish} onDirty={markDirty} />
      case 'settings':
        return <PortalSettingsTab settings={raw.settings} onChanged={publish} />
      case 'sections':
        return <CrudSection key="sections" {...sectionsTab(raw)} onChanged={publish} />
      case 'stats':
        return <CrudSection key="stats" {...statsTab(raw)} onChanged={publish} />
      case 'organs':
        return (
          <div className="space-y-4">
            <CrudSection key="organs" {...organsTab(raw)} onChanged={publish} />
            <CrudSection key="cancer-types" {...cancerTypesTab(raw, ctx)} onChanged={publish} />
          </div>
        )
      case 'annotation-stats':
        return (
          <AnnotationStatsTab organs={raw.organs} stats={raw.annotation_stats} onChanged={publish} />
        )
      case 'annotation-categories':
        return <CrudSection key="annotation-categories" {...annotationCategoriesTab(raw, ctx)} onChanged={publish} />
      case 'models':
        return <CrudSection key="models" {...showcaseModelsTab(raw, ctx)} onChanged={publish} />
      case 'examples':
        return <div className="space-y-4">
          <PublishedExamples data={data} />
          <details open={showCandidates} onToggle={event => setShowCandidates(event.currentTarget.open)}>
            <summary className="cursor-pointer py-2 text-sm font-medium text-ink-500">
              {t('管理候选切片')}（{raw.demo_slides.length}）
            </summary>
            {showCandidates && <CrudSection key="demo-slides" {...demoSlidesTab(raw, ctx)} onChanged={publish} />}
          </details>
        </div>
      case 'steps':
        return <CrudSection key="steps" {...stepsTab(raw)} onChanged={publish} />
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
          onClick={refresh}
        >
          {t("刷新")}</Button>
      </ConsolePageHeader>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {GROUPS.map(({ key, label, hint, icon: Icon }) => (
          <button key={key} type="button" aria-pressed={group === key} onClick={() => open(key)}
            className={`rounded-2xl border p-4 text-left transition-colors hover:border-pine-500 ${group === key
              ? 'border-pine-600 bg-pine-50 ring-1 ring-pine-600' : 'border-sand-300 bg-white'}`}>
            <span className="flex items-center gap-2 font-semibold"><Icon size={17} className="shrink-0 text-pine-600" />{t(label)}</span>
            <span className="mt-2 block text-xs leading-5 text-ink-500">{t(hint)}</span>
          </button>
        ))}
      </div>

      {group === 'advanced' && <p className="text-sm text-ink-500">{t('高级维护包含原始配置和旧版栏目。日常修改请使用上方四个入口。')}</p>}
      {(group === 'advanced' || group === 'data') && <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs items={group === 'data' ? OVERVIEW : ADVANCED} value={tab} onChange={key => open(group, key)} />
        {group === 'data' && <a className="text-sm font-medium text-pine-700 hover:underline" target="_blank" rel="noreferrer"
          href={tab.startsWith('annotation') ? '/#annotations' : '/#coverage'}>{t('查看前台图表')} ↗</a>}
      </div>}

      {t(error ? <ErrorNotice error={error} onRetry={refresh} /> : null)}

      {retrying && <p role="status" className="text-sm text-ink-500">{t('正在重新连接门户服务…')}</p>}
      {error && data ? <p role="status" className="text-sm text-ink-500">
        {t('当前显示上次读取的内容，刷新成功后可继续编辑。')}
      </p> : null}
      {t(loading && !data ? (
        <Spinner label={t("正在加载门户内容")} />
      ) : data ? (
        <fieldset key={revision} className="min-w-0" disabled={loading || !!error}>{renderTab()}</fieldset>
      ) : error ? null : (
        <EmptyState title={t("暂无门户内容")} description={t("未能读取 /admin/portal，请稍后重试。")} />
      ))}
      <button type="button" className="inline-flex items-center gap-2 py-2 text-sm text-ink-500 hover:text-pine-700"
        aria-expanded={group === 'advanced'} onClick={() => open(group === 'advanced' ? 'menu' : 'advanced')}>
        <Settings2 size={15} />{group === 'advanced' ? t('返回常用设置') : t('高级维护')}
      </button>
    </div>
  )
}
