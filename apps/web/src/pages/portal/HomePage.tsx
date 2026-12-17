import { useCallback, useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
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
  const [data, setData] = useState<PortalPayload | null>(() => api.snapshot<PortalPayload>('/portal') ?? null)
  const [loading, setLoading] = useState(!data)
  const [error, setError] = useState<unknown>(null)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const load = useCallback(() => {
    setLoading(!api.snapshot('/portal')); setError(null)
    api.get<PortalPayload>('/portal').then(payload => {
      registerContentTranslations(payload); setData(payload); setLoading(false)
    }).catch(err => { setError(err); setLoading(false) })
  }, [])
  useEffect(() => {
    load()
    const refresh = (event: StorageEvent) => {
      if (event.key === 'portal-menu-updated') load()
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [load])
  useEffect(() => {
    if (['#coverage', '#annotations', '#data'].includes(location.hash)) setOverviewOpen(true)
    if (!loading) return schedulePortalScroll(location.hash)
  }, [loading, location.hash, location.key])
  if (location.hash === '#workspace') return <ViewerPage />
  return <>
    <section id="introduction" className="lamina-container pb-2 pt-8">
      <h1 className="mb-5 text-2xl font-semibold text-ink">{t('预置模型库')}</h1>
      <ModelShowcase />
    </section>
    {loading ? <div className="lamina-container py-6"><Spinner label={t('正在加载切片')} /></div> : error ?
      <div className="lamina-container py-6"><ErrorNotice error={error} onRetry={load} /></div> : <>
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
