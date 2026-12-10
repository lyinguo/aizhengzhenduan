import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, Ruler, Tag } from 'lucide-react'
import { PortalLink } from './PortalLink'
import {
  PortalDemoSlide,
  PortalHero,
  formatCount,
  formatMicron,
  resolveCta,
  slideThumbnailUrl,
} from './types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface HeroSectionProps {
  hero?: PortalHero | null
  slide?: PortalDemoSlide | null
}

function SlidePreview({ slide }: { slide: PortalDemoSlide }) {
  useI18n()
  const [failed, setFailed] = useState(false)
  const width = slide.width || 0
  const height = slide.height || 0
  const ratio = width > 0 && height > 0 ? `${width} / ${height}` : '4 / 3'
  const title = slide.title || slide.name || '演示切片'
  const tags = slide.tags?.filter(Boolean) || []

  return (
    <Link
      to={`/viewer/${slide.slide_id}`}
      aria-label={t('打开阅片器：') + t(title)}
      className="group block overflow-hidden rounded-2xl border border-sand-300/80 bg-sand-50 shadow-card transition-colors hover:border-pine-600"
    >
      <div className="flex items-center justify-between gap-3 border-b border-sand-300/70 px-4 py-2.5">
        <span className="truncate font-mono text-[11px] uppercase tracking-[0.18em] text-ink-400">
          {t(slide.slide_id)}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] uppercase tracking-[0.18em] text-pine-600">
          SLIDE
          <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
        </span>
      </div>

      <div className="relative bg-sand-200" style={{ aspectRatio: ratio }}>
        {t(failed ? (
          <div className="flex h-full w-full items-center justify-center px-6 text-center text-xs text-ink-400">
            {t("缩略图暂不可用")}</div>
        ) : (
          <img
            src={slideThumbnailUrl(slide.slide_id)}
            alt={t(title)}
            loading="lazy"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover"
          />
        ))}

        {t(tags.length ? (
          <ul className="absolute left-3 top-3 flex flex-wrap gap-1.5">
            {t(tags.map((tag) => (
              <li
                key={tag}
                className="inline-flex items-center gap-1 rounded-full bg-sand-50/90 px-2.5 py-0.5 text-[11px] font-medium text-ink backdrop-blur"
              >
                <Tag className="h-3 w-3 text-coral-500" />
                {t(tag)}
              </li>
            )))}
          </ul>
        ) : null)}

        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink/85 via-ink/55 to-transparent px-4 pb-3 pt-10 text-sand-50">
          <p className="truncate text-sm font-medium">{t(title)}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-sand-200">
            <span className="inline-flex items-center gap-1">
              <Ruler className="h-3 w-3" />
              {t(width && height ? `${formatCount(width)} × ${formatCount(height)} px` : '—')}
            </span>
            <span>{t(formatMicron(slide.mpp_x))}</span>
            {t(slide.objective_power ? <span>{t(slide.objective_power)}×</span> : null)}
            {t(slide.organ_code ? <span>{t(slide.organ_code)}</span> : null)}
          </p>
        </div>
      </div>

      {t(slide.description ? (
        <p className="border-t border-sand-300/70 px-4 py-3 text-xs leading-relaxed text-ink-500">
          {t(slide.description)}
        </p>
      ) : null)}
    </Link>
  )
}

/** 首屏：左栏社论式排版 + 右栏切片预览卡片。 */
export function HeroSection({ hero, slide }: HeroSectionProps) {
  useI18n()
  const primary = resolveCta(hero?.cta_primary, '打开示例切片', '#workspace')
  const secondary = resolveCta(hero?.cta_secondary, '登录工作台', '/console')

  return (
    <section id="introduction" className="scroll-mt-16 border-b border-sand-300/70">
      <div className="lamina-container py-14 lg:py-24">
        <div className="grid items-start gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-7">
            <p className="flex items-center gap-3 font-mono text-xs uppercase tracking-[0.2em] text-pine-600">
              <span aria-hidden="true" className="h-px w-8 bg-coral-500" />
              {t(hero?.eyebrow || '数字病理科研工作台')}
            </p>
            <h1 className="mt-6 text-4xl font-semibold leading-[1.12] tracking-tight text-ink sm:text-5xl lg:text-[56px]">
              {t(hero?.title || '在浏览器中查看和分析全切片')}
            </h1>
            <p className="mt-6 max-w-xl text-base leading-relaxed text-ink-500 sm:text-lg">
              {t(hero?.subtitle || '从多器官组织到细胞尺度，先看清数据覆盖，再亲手体验分析流程。')}
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-3">
              <PortalLink
                href={primary.href}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-pine-600 px-6 text-base font-medium text-white transition-colors hover:bg-pine-700"
              >
                {t(primary.label)}
                <ArrowRight className="h-4 w-4" />
              </PortalLink>
              <PortalLink
                href={secondary.href}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-sand-300 bg-white px-6 text-base font-medium text-ink transition-colors hover:border-pine-600 hover:text-pine-700"
              >
                {t(secondary.label)}
              </PortalLink>
            </div>

            {t(hero?.note ? (
              <p className="mt-6 font-mono text-xs tracking-wide text-ink-400">{t(hero.note)}</p>
            ) : null)}
          </div>

          <div className="lg:col-span-5">
            {t(slide ? (
              <SlidePreview slide={slide} />
            ) : (
              <div className="rounded-2xl border border-dashed border-sand-300 px-6 py-16 text-center">
                <p className="font-mono text-xs uppercase tracking-[0.2em] text-ink-300">SLIDE</p>
                <p className="mt-3 text-sm text-ink-400">{t("演示切片尚未就绪")}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
