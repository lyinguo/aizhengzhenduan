import { useMemo, useState } from 'react'
import { ChevronDown, RotateCcw } from 'lucide-react'
import { Badge, Button, EmptyState } from '../ui'
import { BarList } from './BarList'
import { DonutChart } from './DonutChart'
import {
  PortalOrgan,
  PortalSection,
  formatCount,
  formatPercent,
  pickColor,
} from './types'

interface OrganCoverageProps {
  section?: PortalSection
  organs: PortalOrgan[]
  instancesLabel?: string
  index?: string
}

/** #coverage：器官卡片（可展开癌种）+ 环形图与条形列表联动。 */
export function OrganCoverage({ section, organs, instancesLabel, index = '01' }: OrganCoverageProps) {
  const [expanded, setExpanded] = useState<string[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)

  const activeKey = hovered ?? selected
  const selectedOrgan = organs.find((organ) => organ.id === selected) || null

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

  const toggleExpand = (organId: string) => {
    setExpanded((prev) =>
      prev.includes(organId) ? prev.filter((id) => id !== organId) : [...prev, organId],
    )
  }

  return (
    <section id="coverage" className="scroll-mt-16 border-b border-sand-300/70">
      <div className="lamina-container py-16 lg:py-24">
        <div className="max-w-2xl">
          <p className="font-mono text-xs tracking-[0.2em] text-ink-300">{index}</p>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            {section?.title || '器官与癌种覆盖'}
          </h2>
          {section?.subtitle ? (
            <p className="mt-3 text-sm leading-relaxed text-ink-500 sm:text-base">{section.subtitle}</p>
          ) : null}
        </div>

        {organs.length ? (
          <>
            <ul className="mt-10 grid gap-3 lg:grid-cols-5">
              {organs.map((organ, i) => {
                const isOpen = expanded.includes(organ.id)
                const isSelected = organ.id === selected
                const panelId = `organ-cancers-${organ.id}`
                const cancers = organ.cancer_types || []
                return (
                  <li key={organ.id}>
                    <div
                      className={`h-full overflow-hidden rounded-2xl border transition-colors ${
                        isSelected
                          ? 'border-pine-600 bg-pine-50/60'
                          : 'border-sand-300/70 bg-sand-50 hover:border-sand-400'
                      }`}
                    >
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                        aria-label={`${organ.name_zh}：${cancers.length} 个癌种，点击${isOpen ? '收起' : '展开'}`}
                        onClick={() => toggleExpand(organ.id)}
                        className="w-full p-4 text-left"
                      >
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-300">
                            {organ.code}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-ink-400">
                            {formatPercent(organ.percent)}
                          </span>
                        </span>
                        <span className="mt-2 flex items-baseline gap-2">
                          <span className="text-lg font-semibold text-ink">{organ.name_zh}</span>
                          <span className="truncate text-xs text-ink-400">{organ.name_en}</span>
                        </span>
                        <span className="mt-3 flex items-end justify-between gap-2">
                          <span>
                            <span className="block text-2xl font-semibold tabular-nums text-ink">
                              {formatCount(organ.instances)}
                            </span>
                            <span className="mt-0.5 block text-[11px] text-ink-400">
                              {instancesLabel || ''}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-ink-400">
                            {String(cancers.length).padStart(2, '0')}
                            <ChevronDown
                              className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                            />
                          </span>
                        </span>
                      </button>

                      {isOpen ? (
                        <ul id={panelId} className="space-y-2.5 border-t border-sand-300/70 px-4 py-3">
                          {cancers.map((cancer) => (
                            <li key={cancer.id} className="flex items-start gap-2 text-xs">
                              <span
                                aria-hidden="true"
                                className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                                  cancer.is_private ? 'bg-coral-500' : 'bg-pine-500'
                                }`}
                              />
                              <span className="min-w-0">
                                <span className="block font-medium text-ink">{cancer.name_zh}</span>
                                {cancer.name_en ? (
                                  <span className="block text-ink-400">{cancer.name_en}</span>
                                ) : null}
                                <span
                                  className={`block font-mono text-[11px] ${
                                    cancer.is_private ? 'text-coral-600' : 'text-ink-300'
                                  }`}
                                >
                                  {cancer.cohort || cancer.code}
                                </span>
                              </span>
                              {cancer.is_private ? (
                                <Badge tone="coral" className="ml-auto shrink-0">
                                  私有
                                </Badge>
                              ) : null}
                            </li>
                          ))}
                          {organ.as_of ? (
                            <li className="pt-1 font-mono text-[11px] text-ink-300">{organ.as_of}</li>
                          ) : null}
                        </ul>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>

            {section?.body ? (
              <p className="mt-4 text-xs text-ink-400">{section.body}</p>
            ) : null}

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
                    aria-label="重置为全部器官"
                    onClick={() => setSelected(null)}
                  >
                    全部器官
                  </Button>
                </div>
                <div className="mt-4 flex justify-center">
                  <DonutChart
                    items={chartItems}
                    activeKey={activeKey}
                    selectedKey={selected}
                    onSelect={setSelected}
                    onHover={setHovered}
                    ariaLabel="各器官标注实例占比环形图"
                    centerLabel={instancesLabel || ''}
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
                  ariaLabel="各器官标注实例条形列表"
                />
                {selectedOrgan ? (
                  <div className="mt-4 flex flex-wrap items-baseline gap-x-6 gap-y-2 rounded-xl border border-sand-300/70 bg-sand-50 px-4 py-3">
                    <span className="text-sm font-medium text-ink">
                      {selectedOrgan.name_zh}
                      {selectedOrgan.name_en ? (
                        <span className="ml-2 text-xs text-ink-400">{selectedOrgan.name_en}</span>
                      ) : null}
                    </span>
                    <span className="font-mono text-xs tabular-nums text-ink-500">
                      {formatCount(selectedOrgan.instances)}
                    </span>
                    <span className="font-mono text-xs tabular-nums text-ink-500">
                      {formatPercent(selectedOrgan.percent)}
                    </span>
                    <span className="font-mono text-xs uppercase tracking-wider text-ink-300">
                      {selectedOrgan.code}
                    </span>
                    {selectedOrgan.as_of ? (
                      <span className="font-mono text-xs text-ink-300">{selectedOrgan.as_of}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : (
          <div className="mt-10">
            <EmptyState title="暂无器官数据" description="后台尚未配置器官与癌种覆盖。" />
          </div>
        )}
      </div>
    </section>
  )
}
