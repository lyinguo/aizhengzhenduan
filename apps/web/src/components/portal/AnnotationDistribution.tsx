import { useMemo, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { Button, EmptyState } from '../ui'
import { BarList } from './BarList'
import { DonutChart } from './DonutChart'
import {
  PortalAnnotationCategory,
  PortalOrgan,
  PortalSection,
  formatCount,
  pickColor,
} from './types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface AnnotationDistributionProps {
  section?: PortalSection
  organs: PortalOrgan[]
  totalInstances?: number
  categories: PortalAnnotationCategory[]
  categoriesLabel?: string
  index?: string
}

/** #annotations：按器官的标注实例占比（环形图 + 排序条形列表）与标注类别分布。 */
export function AnnotationDistribution({
  section,
  organs,
  totalInstances,
  categories,
  categoriesLabel,
  index = '02',
}: AnnotationDistributionProps) {
  const { locale } = useI18n()
  const [selected, setSelected] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const activeKey = hovered ?? selected

  const chartItems = useMemo(
    () =>
      organs.map((organ, i) => ({
        key: organ.id,
        label: organ.name_zh,
        hint: organ.name_en,
        value: organ.instances || 0,
        color: pickColor(i),
      })),
    [organs],
  )

  const total = useMemo(() => {
    if (typeof totalInstances === 'number') return totalInstances
    return organs.reduce((acc, organ) => acc + (organ.instances || 0), 0)
  }, [organs, totalInstances])

  const maxCategory = categories.reduce((acc, item) => Math.max(acc, item.instances || 0), 0)
  const title = !section?.title || section.title === '有效标注实例' ? '标注实例分布（配置统计）' : section.title

  return (
    <section id="annotations" className="scroll-mt-16 border-b border-sand-300/70">
      <div className="lamina-container py-16 lg:py-24">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-2xl">
            <p className="font-mono text-xs tracking-[0.2em] text-ink-300">{t(index)}</p>
            <h2 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
              {t(title)}
            </h2>
            {t(section?.subtitle ? (
              <p className="mt-3 text-sm leading-relaxed text-ink-500 sm:text-base">
                {t(section.subtitle)}
              </p>
            ) : null)}
            <p className="mt-3 rounded-lg border border-sand-300 bg-sand-50 p-3 text-xs leading-relaxed text-ink-500">{t('数据来源：后台维护的标注统计与类别配置，包含平台样例；不是本机AI自动检出数，也不等于当前可浏览切片数量。')}</p>
          </div>
          <div className="text-left">
            <p className="text-4xl font-semibold tabular-nums text-ink sm:text-5xl">
              {t(formatCount(total))}
            </p>
            <p className="mt-1 text-xs text-ink-400">{t('配置统计实例合计')}</p>
          </div>
        </div>

        {t(organs.length ? (
          <div className="mt-10 grid items-start gap-8 lg:grid-cols-12">
            <div className="lamina-panel p-6 lg:col-span-5">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink-400">
                  SHARE
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                  disabled={!selected}
                  aria-label={t("重置为全部器官")}
                  onClick={() => setSelected(null)}
                >
                  {t("全部器官")}</Button>
              </div>
              <div className="mt-4 flex justify-center">
                <DonutChart
                  items={chartItems}
                  activeKey={activeKey}
                  selectedKey={selected}
                  onSelect={setSelected}
                  onHover={setHovered}
                  ariaLabel="各器官有效标注实例占比环形图"
                  centerLabel={title}
                  centerValue={formatCount(total)}
                />
              </div>
            </div>

            <div className="lg:col-span-7">
              <BarList
                items={chartItems}
                activeKey={activeKey}
                selectedKey={selected}
                onSelect={setSelected}
                onHover={setHovered}
                ariaLabel="各器官有效标注实例条形列表（按实例数排序）"
              />
              {t(section?.body ? <p className="mt-4 text-xs text-ink-400">{t(section.body)}</p> : null)}
            </div>
          </div>
        ) : (
          <div className="mt-10">
            <EmptyState title={t("暂无标注统计")} description={t("后台尚未配置各器官的标注实例。")} />
          </div>
        ))}

        {t(categories.length ? (
          <div className="mt-12">
            <div className="flex items-baseline justify-between gap-4 border-b border-sand-300/70 pb-3">
              <h3 className="text-sm font-semibold text-ink">{t(categoriesLabel || '标注类别')}</h3>
              <span className="font-mono text-xs tabular-nums text-ink-400">
                {t(String(categories.length).padStart(2, '0'))}
              </span>
            </div>
            <ul className="mt-4 grid gap-2 lg:grid-cols-5">
              {t(categories.map((category, i) => {
                const color = pickColor(i, category.color)
                const width = maxCategory > 0 ? ((category.instances || 0) / maxCategory) * 100 : 0
                return (
                  <li
                    key={category.id}
                    className="rounded-xl border border-sand-300/60 bg-sand-50 px-3 py-2.5"
                  >
                    <div className="flex items-baseline gap-2">
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-sm"
                        style={{ backgroundColor: color }}
                      />
                      <span className="truncate text-xs font-medium text-ink">{t(category.name)}</span>
                      <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-ink-500">
                        {t(formatCount(category.instances))}
                      </span>
                    </div>
                    {t(locale === 'zh' && category.name_en ? (
                      <p className="mt-0.5 truncate text-[11px] text-ink-300">{category.name_en}</p>
                    ) : null)}
                    <span className="mt-2 block h-1 w-full overflow-hidden rounded-full bg-sand-200">
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${width}%`, backgroundColor: color }}
                      />
                    </span>
                  </li>
                )
              }))}
            </ul>
          </div>
        ) : null)}
      </div>
    </section>
  )
}
