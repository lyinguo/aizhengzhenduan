import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, Ruler } from 'lucide-react'
import { EmptyState } from '../ui'
import {
  PortalDemoSlide,
  PortalSection,
  PortalShowcaseModel,
  formatCount,
  formatMicron,
  slideThumbnailUrl,
} from './types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface ModelShowcaseProps {
  section?: PortalSection
  models: PortalShowcaseModel[]
  slides: PortalDemoSlide[]
  index?: string
}

interface LegendChip {
  label: string
  color?: string
}

function readLegend(legend: unknown): LegendChip[] {
  if (!Array.isArray(legend)) return []
  const chips: LegendChip[] = []
  for (const entry of legend) {
    if (typeof entry === 'string') {
      chips.push({ label: entry })
      continue
    }
    if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>
      const label = record.label ?? record.name ?? record.title
      if (typeof label === 'string' && label) {
        chips.push({ label, color: typeof record.color === 'string' ? record.color : undefined })
      }
    }
  }
  return chips
}

function SlideRow({ slide }: { slide: PortalDemoSlide }) {
  useI18n()
  const [failed, setFailed] = useState(false)
  const title = slide.title || slide.name || slide.slide_id
  const tags = slide.tags?.filter(Boolean) || []
  return (
    <li>
      <Link
        to={`/viewer/${slide.slide_id}`}
        aria-label={t('打开阅片器：') + t(title)}
        className="group flex h-full gap-4 rounded-2xl border border-sand-300/70 bg-sand-50 p-4 transition-colors hover:border-pine-600"
      >
        <div className="relative h-24 w-32 shrink-0 overflow-hidden rounded-xl border border-sand-300/70 bg-sand-200">
          {t(failed ? (
            <span className="flex h-full w-full items-center justify-center px-2 text-center text-[11px] text-ink-400">
              {t("缩略图暂不可用")}</span>
          ) : (
            <img
              src={slideThumbnailUrl(slide.slide_id)}
              alt={t(title)}
              loading="lazy"
              onError={() => setFailed(true)}
              className="h-full w-full object-cover"
            />
          ))}
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink group-hover:text-pine-700">{t(title)}</p>
          <p className="mt-1 text-xs text-pine-700">{t('已保存结果类型')} · {slide.result_kinds?.length ?? 0} · {t('打开后可运行区域分析')}</p>
          {t(slide.description ? (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-500">{t(slide.description)}</p>
          ) : null)}
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-ink-400">
            <span className="inline-flex items-center gap-1">
              <Ruler className="h-3 w-3" />
              {t(slide.width && slide.height
                ? `${formatCount(slide.width)} × ${formatCount(slide.height)}`
                : '—')}
            </span>
            <span>{t(formatMicron(slide.mpp_x))}</span>
            {t(slide.organ_code ? <span>{t(slide.organ_code)}</span> : null)}
          </p>
          {t(tags.length ? (
            <p className="mt-2 flex flex-wrap gap-1.5">
              {t(tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full bg-sand-200 px-2 py-0.5 text-[11px] text-ink-500"
                >
                  {t(tag)}
                </span>
              )))}
            </p>
          ) : null)}
        </div>
      </Link>
    </li>
  )
}

/** #workspace：模型展示卡片 + 可体验的演示切片列表。 */
export function ModelShowcase({ section, models, slides, index = '03' }: ModelShowcaseProps) {
  useI18n()
  const firstSlideId = slides[0]?.slide_id
  const modelHref = (key: string) => {
    const query = new URLSearchParams({ model: key })
    return `/viewer${firstSlideId ? '/' + firstSlideId : ''}?${query.toString()}`
  }

  return (
    <section id="models" className="scroll-mt-16 border-b border-sand-300/70">
      <div className="lamina-container py-10 lg:py-14">
        <div className="max-w-2xl">
          <p className="font-mono text-xs tracking-[0.2em] text-ink-300">{t(index)}</p>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            {t(section?.title || '同一切片，五重洞察')}
          </h2>
          {t(section?.subtitle ? (
            <p className="mt-3 text-sm leading-relaxed text-ink-500 sm:text-base">{t(section.subtitle)}</p>
          ) : null)}
          <p className="mt-3 text-sm leading-relaxed text-ink-500">{t('选择下方真实切片，在「分析」页签登录、框选ROI并调用模型。未计算的模型显示暂无结果；完成后会保存并自动显示，模型适用范围以实际训练任务为准。')}</p>
        </div>

        {t(models.length ? (
          <ul className="mt-10 grid gap-4 lg:grid-cols-3">
            {t(models.map((model, i) => {
              const legend = readLegend(model.legend)
              return (
                <li key={model.key}>
                  <Link
                    to={modelHref(model.key)}
                    aria-label={t('在阅片器中打开模型：') + t(model.title)}
                    className="group flex h-full flex-col rounded-2xl border border-sand-300/70 bg-sand-50 p-5 transition-colors hover:border-pine-600"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-xs tabular-nums text-ink-300">
                        {t(String(i + 1).padStart(2, '0'))}
                      </span>
                      {t(model.badge ? (
                        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-pine-600">
                          {t(model.badge)}
                        </span>
                      ) : null)}
                    </div>
                    <h3 className="mt-4 text-lg font-semibold text-ink group-hover:text-pine-700">
                      {t(model.title)}
                    </h3>
                    {t(model.subtitle ? (
                      <p className="mt-1 font-mono text-xs text-ink-400">{t(model.subtitle)}</p>
                    ) : null)}
                    {t(model.description ? (
                      <p className="mt-3 text-sm leading-relaxed text-ink-500">{t(model.description)}</p>
                    ) : null)}
                    {t(legend.length ? (
                      <ul className="mt-4 flex flex-wrap gap-1.5">
                        {t(legend.map((chip) => (
                          <li
                            key={chip.label}
                            className="inline-flex items-center gap-1 rounded-full border border-sand-300 px-2 py-0.5 text-[11px] text-ink-500"
                          >
                            {t(chip.color ? (
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: chip.color }}
                              />
                            ) : null)}
                            {t(chip.label)}
                          </li>
                        )))}
                      </ul>
                    ) : null)}
                    <span className="mt-5 inline-flex items-center gap-1 text-xs font-medium text-pine-700">
                      {t(model.kind || model.key)}
                      <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                    </span>
                  </Link>
                </li>
              )
            }))}
          </ul>
        ) : (
          <div className="mt-10">
            <EmptyState title={t("暂无展示模型")} description={t("后台尚未配置可展示的模型。")} />
          </div>
        ))}

        {t(slides.length ? (
          <div className="mt-12">
            <div className="flex items-baseline justify-between gap-4 border-b border-sand-300/70 pb-3">
              <h3 className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink-400">SLIDES</h3>
              <span className="font-mono text-xs tabular-nums text-ink-400">
                {t(String(slides.length).padStart(2, '0'))}
              </span>
            </div>
            <ul className="mt-4 grid gap-4 lg:grid-cols-2">
              {t(slides.map((slide) => (
                <SlideRow key={slide.slide_id} slide={slide} />
              )))}
            </ul>
          </div>
        ) : null)}
      </div>
    </section>
  )
}
