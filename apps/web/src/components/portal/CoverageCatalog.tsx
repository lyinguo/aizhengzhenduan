import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { t, useI18n } from '../../lib/i18n'
import { coverageSummary } from './coverageSummary'
import { formatCount, type PortalDemoSlide, type PortalOrgan, type PortalSection } from './types'
import { PortalLink } from './PortalLink'

/** Coverage describes configured cancer cohorts and actual public slides; annotation counts live in #annotations. */
export function CoverageCatalog({ section, organs, slides }: { section?: PortalSection; organs: PortalOrgan[]; slides: PortalDemoSlide[] }) {
  const { locale } = useI18n()
  const [expanded, setExpanded] = useState<string[]>([])
  const counts = coverageSummary(organs, slides)
  const title = section?.title && section.title !== '看见覆盖，也看见积累' ? section.title : '器官、癌种与可浏览切片'
  return <section id="coverage" className="scroll-mt-16 border-b border-sand-300/70">
    <div className="lamina-container py-8 lg:py-10">
      <p className="font-mono text-xs tracking-[0.2em] text-ink-300">01</p>
      <h2 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{t(title)}</h2>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-ink-500">{t('这里区分配置的器官癌种目录与当前真正可打开的切片；标注数量和类别分布统一放在02。')}</p>
      <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label={t('覆盖与切片数量')}>
        {[
          ['配置器官', counts.organs], ['配置癌种', counts.cancerTypes],
          ['公开研究切片', counts.research], ['合成示例切片', counts.synthetic],
        ].map(([label, value]) => <div key={label} className="rounded-xl border border-sand-300 bg-sand-50 p-4">
          <dt className="text-xs text-ink-500">{t(String(label))}</dt><dd className="mt-2 text-2xl font-semibold tabular-nums">{formatCount(Number(value))}</dd>
        </div>)}
      </dl>
      <p className="mt-3 text-xs text-ink-400">{t('癌种目录不等于本机已拥有对应切片或专用模型；可浏览对象以下方真实目录为准。')}</p>
      <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={t('器官与癌种目录')}>
        {organs.map(organ => {
          const cancers = organ.cancer_types || [], open = expanded.includes(organ.id)
          return <li key={organ.id} className="rounded-xl border border-sand-300 bg-white">
            <button type="button" className="flex w-full items-center justify-between gap-3 p-4 text-left"
              aria-expanded={open} aria-controls={'coverage-cancers-' + organ.id}
              onClick={() => setExpanded(previous => open ? previous.filter(id => id !== organ.id) : [...previous, organ.id])}>
              <span><span className="font-semibold">{t(organ.name_zh)}</span>{locale === 'zh' && organ.name_en ? <span className="ml-2 text-xs text-ink-400">{organ.name_en}</span> : null}
                <span className="mt-1 block font-mono text-xs text-ink-400">{organ.code} · {cancers.length} {t('个癌种')}</span></span>
              <ChevronDown className={'h-4 w-4 ' + (open ? 'rotate-180' : '')} />
            </button>
            {open ? <ul id={'coverage-cancers-' + organ.id} className="space-y-2 border-t border-sand-300 p-4 text-xs">{cancers.map(cancer => <li key={cancer.id}>
              <span>{t(cancer.name_zh)}</span><span className="ml-2 font-mono text-ink-400">{cancer.cohort || cancer.code}</span>{cancer.is_private ? <span className="ml-2 text-coral-600">{t('私有')}</span> : null}
            </li>)}</ul> : null}
          </li>
        })}
      </ul>
      <p className="mt-6 text-sm"><PortalLink href="#models" className="font-medium text-pine-700 underline underline-offset-4">{t('前往03选择真实切片与模型')} →</PortalLink></p>
    </div>
  </section>
}
