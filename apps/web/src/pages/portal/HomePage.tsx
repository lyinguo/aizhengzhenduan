import { useCallback, useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { api } from '../../lib/api'
import { ErrorNotice, Spinner } from '../../components/ui'
import { AnnotationDistribution } from '../../components/portal/AnnotationDistribution'
import { HeroSection } from '../../components/portal/HeroSection'
import { ModelShowcase } from '../../components/portal/ModelShowcase'
import { OrganCoverage } from '../../components/portal/OrganCoverage'
import { PortalLink } from '../../components/portal/PortalLink'
import { WorkflowSteps } from '../../components/portal/WorkflowSteps'
import {
  PortalPayload,
  PortalSection,
  PortalStat,
  findSection,
} from '../../components/portal/types'
// localized-interface-v1
import { t, useI18n, registerContentTranslations } from "../../lib/i18n"


/** 部署要点为静态说明（接口未提供该粒度内容）。 */
const DEPLOY_POINTS = [
  {
    title: 'Docker Compose 一键启动',
    body: '一条命令拉起前端、API 与推理服务，端口与路径全部由环境变量配置。',
  },
  {
    title: 'MySQL 容器化运行',
    body: '数据库运行在容器内，元数据与产物目录挂载到宿主机，便于备份与迁移。',
  },
  {
    title: '开源模型本地权重',
    body: 'SAM、Phikon 等权重落到本地目录后即可离线运行分析，不依赖外部服务。',
  },
]

function StatsBand({ section, stats }: { section?: PortalSection; stats: PortalStat[] }) {
  useI18n()
  if (!stats.length) return null
  const columns =
    stats.length >= 5
      ? 'lg:grid-cols-5'
      : stats.length === 4
        ? 'lg:grid-cols-4'
        : stats.length === 3
          ? 'lg:grid-cols-3'
          : 'lg:grid-cols-2'

  return (
    <section className="border-b border-sand-300/70 bg-sand-50/70">
      <div className="lamina-container py-14">
        {t(section?.title ? (
          <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-ink-400">
            {t(section.title)}
          </h2>
        ) : null)}
        {t(section?.subtitle ? (
          <p className="mt-2 max-w-2xl text-sm text-ink-500">{t(section.subtitle)}</p>
        ) : null)}

        <dl
          className={`mt-8 grid gap-px overflow-hidden rounded-2xl border border-sand-300/70 bg-sand-300/70 ${columns}`}
        >
          {t(stats.map((stat, i) => (
            <div key={`${stat.label}-${i}`} className="bg-sand-50 p-6">
              <dt className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium uppercase tracking-wide text-ink-400">
                  {t(stat.label)}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-ink-300">
                  {t(String(i + 1).padStart(2, '0'))}
                </span>
              </dt>
              <dd className="mt-3">
                <p className="flex items-baseline gap-1">
                  <span className="text-4xl font-semibold tabular-nums text-ink">{t(stat.value)}</span>
                  {t(stat.unit ? <span className="text-sm text-ink-400">{t(stat.unit)}</span> : null)}
                </p>
                {t(stat.note ? <p className="mt-2 text-xs text-ink-400">{t(stat.note)}</p> : null)}
              </dd>
            </div>
          )))}
        </dl>
      </div>
    </section>
  )
}

function DeploySection({ section }: { section?: PortalSection }) {
  useI18n()
  return (
    <section className="border-b border-sand-300/70">
      <div className="lamina-container py-16 lg:py-24">
        <div className="grid gap-10 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <p className="font-mono text-xs tracking-[0.2em] text-ink-300">05</p>
            <h2 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
              {t(section?.title || '私有化部署')}
            </h2>
            {t(section?.subtitle ? (
              <p className="mt-3 text-sm leading-relaxed text-ink-500 sm:text-base">
                {t(section.subtitle)}
              </p>
            ) : null)}
            {t(section?.body ? (
              <p className="mt-4 border-l-2 border-coral-500 pl-4 text-sm leading-relaxed text-ink-500">
                {t(section.body)}
              </p>
            ) : null)}
          </div>

          <ol className="grid gap-px overflow-hidden rounded-2xl border border-sand-300/70 bg-sand-300/70 lg:col-span-7">
            {t(DEPLOY_POINTS.map((point, i) => (
              <li key={point.title} className="flex gap-4 bg-sand-50 p-5">
                <span className="font-mono text-xs tabular-nums text-ink-300">
                  {t(String(i + 1).padStart(2, '0'))}
                </span>
                <span>
                  <span className="block text-sm font-semibold text-ink">{t(point.title)}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-ink-500">
                    {t(point.body)}
                  </span>
                </span>
              </li>
            )))}
          </ol>
        </div>
      </div>
    </section>
  )
}

function ClosingCta({ section }: { section?: PortalSection }) {
  useI18n()
  if (!section?.cta_label && !section?.title) return null
  return (
    <section className="bg-ink text-sand-50">
      <div className="lamina-container py-16 lg:py-20">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-2xl">
            <p className="font-mono text-xs tracking-[0.2em] text-sand-400">06</p>
            <h2 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
              {t(section?.title || '')}
            </h2>
            {t(section?.subtitle ? (
              <p className="mt-3 text-sm leading-relaxed text-sand-200 sm:text-base">
                {t(section.subtitle)}
              </p>
            ) : null)}
          </div>
          <PortalLink
            href={section?.cta_href || '#workspace'}
            className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-coral-500 px-6 text-base font-medium text-white transition-colors hover:bg-coral-600"
          >
            {t(section?.cta_label || '开始体验')}
            <ArrowRight className="h-4 w-4" />
          </PortalLink>
        </div>
      </div>
    </section>
  )
}

export default function HomePage() {
  useI18n()
  const [data, setData] = useState<PortalPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    api
      .get<PortalPayload>('/portal')
      .then((payload) => {
        registerContentTranslations(payload)
        setData(payload)
        setLoading(false)
      })
      .catch((err) => {
        setError(err)
        setLoading(false)
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const organs = data?.organs || []
  const slides = data?.demo_slides || []
  const annotationsSection = findSection(data, 'annotations')
  const modelsSection = findSection(data, 'models')
  const categoryStat = data?.stats?.find((stat) => stat.label.includes('类别'))

  return (
    <>
      <HeroSection hero={data?.settings?.hero} slide={slides[0] || null} />

      {t(loading ? (
        <div className="lamina-container py-16">
          <Spinner label={t("正在加载门户内容")} />
        </div>
      ) : error ? (
        <div className="lamina-container py-16">
          <ErrorNotice error={error} onRetry={load} />
        </div>
      ) : (
        <>
          <StatsBand section={findSection(data, 'stats')} stats={data?.stats || []} />
          <OrganCoverage
            section={findSection(data, 'coverage')}
            organs={organs}
            instancesLabel={annotationsSection?.title ?? undefined}
          />
          <AnnotationDistribution
            section={annotationsSection}
            organs={organs}
            totalInstances={data?.total_instances}
            categories={data?.annotation_categories || []}
            categoriesLabel={categoryStat?.label}
          />
          <ModelShowcase
            section={modelsSection}
            models={data?.showcase_models || []}
            slides={slides}
          />
          <WorkflowSteps section={findSection(data, 'workflow')} steps={data?.steps || []} />
          <DeploySection section={findSection(data, 'deploy')} />
          <ClosingCta section={modelsSection} />
        </>
      ))}
    </>
  )
}
