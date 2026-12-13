import { ArrowRight } from 'lucide-react'
import { PortalLink } from './PortalLink'
import { PortalDemoSlide, PortalHero, resolveCta } from './types'
import { t, useI18n } from '../../lib/i18n'
import { PLATFORM_NAME } from '../../lib/branding'

/** Compact introduction, followed immediately by the data overview. */
export function HeroSection({ hero, slide }: { hero?: PortalHero | null; slide?: PortalDemoSlide | null }) {
  useI18n()
  const primary = resolveCta(hero?.cta_primary, '打开示例切片', '#workspace')
  const secondary = resolveCta(hero?.cta_secondary, '登录工作台', '/console')
  const synthetic = slide?.tags?.includes('合成示例')
  const note = synthetic && hero?.note === '真实切片 · 预计算结果 · 即刻交互'
    ? '合成示例 · 已保存分析 · 即刻交互' : hero?.note
  return <section id="introduction" className="scroll-mt-16">
    <div className="lamina-container py-9 lg:py-12">
      <div className="flex flex-col justify-between gap-7 lg:flex-row lg:items-center">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-pine-600">{t(hero?.eyebrow || PLATFORM_NAME)}</p>
          <h1 className="mt-4 text-3xl font-semibold leading-tight tracking-tight text-pine-700 lg:text-4xl">{t(hero?.title || '在浏览器中查看和分析全切片')}</h1>
          <p className="mt-3 text-sm leading-relaxed text-ink-500">{t(hero?.subtitle || '从多器官组织到细胞尺度，先看清数据覆盖，再亲手体验分析流程。')}</p>
        </div>
        <div className="shrink-0 space-y-3 lg:w-56">
          <PortalLink href={primary.href} className="flex h-12 items-center justify-between rounded-2xl bg-pine-600 px-5 font-medium text-white shadow-card hover:bg-pine-700">{t(primary.label)}<ArrowRight className="h-4 w-4" /></PortalLink>
          <div className="flex items-center justify-between gap-3 text-xs text-ink-400">
            <span>{t(note)}</span><PortalLink href={secondary.href} className="shrink-0 text-pine-700 underline">{t(secondary.label)}</PortalLink>
          </div>
        </div>
      </div>
    </div>
  </section>
}
