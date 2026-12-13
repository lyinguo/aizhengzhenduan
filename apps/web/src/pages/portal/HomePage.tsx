import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import ViewerPage from './ViewerPage'
import { api } from '../../lib/api'
import { schedulePortalScroll } from '../../lib/portalNavigation'
import { ErrorNotice, Spinner } from '../../components/ui'
import { AnnotationDistribution } from '../../components/portal/AnnotationDistribution'
import { ModelShowcase } from '../../components/portal/ModelShowcase'
import { CoverageCatalog } from '../../components/portal/CoverageCatalog'
import { type PortalPayload, findSection } from '../../components/portal/types'
import { t, useI18n, registerContentTranslations } from '../../lib/i18n'

export default function HomePage() {
  useI18n()
  const location = useLocation()
  const [data, setData] = useState<PortalPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const load = useCallback(() => {
    setLoading(true); setError(null)
    api.get<PortalPayload>('/portal').then(payload => {
      registerContentTranslations(payload); setData(payload); setLoading(false)
    }).catch(err => { setError(err); setLoading(false) })
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (['#coverage', '#annotations', '#data'].includes(location.hash)) setOverviewOpen(true)
    if (!loading) return schedulePortalScroll(location.hash)
  }, [loading, location.hash, location.key])
  if (location.hash === '#workspace') return <ViewerPage />
  return <>
    <section id="introduction" className="lamina-container flex flex-wrap items-center justify-between gap-4 pb-3 pt-8">
      <div><h1 className="text-2xl font-semibold text-ink">{t('切片分析')}</h1>
        <p className="mt-2 text-sm text-ink-500">{t('选择模型和切片，开始分析或查看已有结果。')}</p></div>
      <Link to="/console/slides" className="rounded-xl bg-pine-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-pine-700">{t('我的切片')}</Link>
    </section>
    {loading ? <div className="lamina-container py-10"><Spinner label={t('正在加载切片')} /></div> : error ?
      <div className="lamina-container py-10"><ErrorNotice error={error} onRetry={load} /></div> : <>
      <ModelShowcase models={data?.showcase_models || []} slides={data?.demo_slides || []} />
      <div className="lamina-container py-6">
        <details id="data" className="scroll-mt-20 rounded-2xl border border-sand-300 bg-white" open={overviewOpen} onToggle={event => setOverviewOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer px-5 py-4 text-sm font-medium text-ink-500">{t('数据概况与标注统计')}</summary>
          <CoverageCatalog section={findSection(data, 'coverage')} organs={data?.organs || []} slides={data?.demo_slides || []} />
          <AnnotationDistribution section={findSection(data, 'annotations')} organs={data?.organs || []}
            totalInstances={data?.total_instances} categories={data?.annotation_categories || []} />
        </details>
      </div>
    </>}
  </>
}
