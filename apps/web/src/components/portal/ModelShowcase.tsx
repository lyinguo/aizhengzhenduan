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
  const [failed, setFailed] = useState(false)
  const title = slide.title || slide.name || slide.slide_id
  const tags = slide.tags?.filter(Boolean) || []
  return (
    <li>
      <Link
        to={`/viewer/${slide.slide_id}`}
        aria-label={`打开阅片器：${title}`}
        className="group flex h-full gap-4 rounded-2xl border border-sand-300/70 bg-sand-50 p-4 transition-colors hover:border-pine-600"
      >
        <div className="relative h-24 w-32 shrink-0 overflow-hidden rounded-xl border border-sand-300/70 bg-sand-200">
          {failed ? (
            <span className="flex h-full w-full items-center justify-center px-2 text-center text-[11px] text-ink-400">
              缩略图暂不可用
            </span>
          ) : (
            <img
              src={slideThumbnailUrl(slide.slide_id)}
              alt={title}
              loading="lazy"
              onError={() => setFailed(true)}
              className="h-full w-full object-cover"
            />
          )}
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink group-hover:text-pine-700">{title}</p>
          {slide.description ? (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-500">{slide.description}</p>
          ) : null}
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-ink-400">
            <span className="inline-flex items-center gap-1">
              <Ruler className="h-3 w-3" />
              {slide.width && slide.height
                ? `${formatCount(slide.width)} × ${formatCount(slide.height)}`
                : '—'}
            </span>
            <span>{formatMicron(slide.mpp_x)}</span>
            {slide.organ_code ? <span>{slide.organ_code}</span> : null}
          </p>
          {tags.length ? (
            <p className="mt-2 flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full bg-sand-200 px-2 py-0.5 text-[11px] text-ink-500"
                >
                  {tag}
                </span>
              ))}
            </p>
          ) : null}
        </div>
      </Link>
    </li>
  )
}

/** #workspace：模型展示卡片 + 可体验的演示切片列表。 */
export function ModelShowcase({ section, models, slides, index = '03' }: ModelShowcaseProps) {
  const firstSlideId = slides[0]?.slide_id
  const modelHref = (key: string) => {
    const query = new URLSearchParams({ model: key })
    if (firstSlideId) query.set('slide_id', firstSlideId)
    return `/viewer?${query.toString()}`
  }

  return (
    <section id="workspace" className="scroll-mt-16 border-b border-sand-300/70">
      <div className="lamina-container py-16 lg:py-24">
        <div className="max-w-2xl">
          <p className="font-mono text-xs tracking-[0.2em] text-ink-300">{index}</p>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            {section?.title || '模型展示'}
          </h2>
          {section?.subtitle ? (
            <p className="mt-3 text-sm leading-relaxed text-ink-500 sm:text-base">{section.subtitle}</p>
          ) : null}
        </div>

        {models.length ? (
          <ul className="mt-10 grid gap-4 lg:grid-cols-3">
            {models.map((model, i) => {
              const legend = readLegend(model.legend)
              return (
                <li key={model.key}>
                  <Link
                    to={modelHref(model.key)}
                    aria-label={`在阅片器中打开模型：${model.title}`}
                    className="group flex h-full flex-col rounded-2xl border border-sand-300/70 bg-sand-50 p-5 transition-colors hover:border-pine-600"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-xs tabular-nums text-ink-300">
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      {model.badge ? (
                        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-pine-600">
                          {model.badge}
                        </span>
                      ) : null}
                    </div>
                    <h3 className="mt-4 text-lg font-semibold text-ink group-hover:text-pine-700">
                      {model.title}
                    </h3>
                    {model.subtitle ? (
                      <p className="mt-1 font-mono text-xs text-ink-400">{model.subtitle}</p>
                    ) : null}
                    {model.description ? (
                      <p className="mt-3 text-sm leading-relaxed text-ink-500">{model.description}</p>
                    ) : null}
                    {legend.length ? (
                      <ul className="mt-4 flex flex-wrap gap-1.5">
                        {legend.map((chip) => (
                          <li
                            key={chip.label}
                            className="inline-flex items-center gap-1 rounded-full border border-sand-300 px-2 py-0.5 text-[11px] text-ink-500"
                          >
                            {chip.color ? (
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: chip.color }}
                              />
                            ) : null}
                            {chip.label}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <span className="mt-5 inline-flex items-center gap-1 text-xs font-medium text-pine-700">
                      {model.kind || model.key}
                      <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="mt-10">
            <EmptyState title="暂无展示模型" description="后台尚未配置可展示的模型。" />
          </div>
        )}

        {slides.length ? (
          <div className="mt-12">
            <div className="flex items-baseline justify-between gap-4 border-b border-sand-300/70 pb-3">
              <h3 className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink-400">SLIDES</h3>
              <span className="font-mono text-xs tabular-nums text-ink-400">
                {String(slides.length).padStart(2, '0')}
              </span>
            </div>
            <ul className="mt-4 grid gap-4 lg:grid-cols-2">
              {slides.map((slide) => (
                <SlideRow key={slide.slide_id} slide={slide} />
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  )
}
