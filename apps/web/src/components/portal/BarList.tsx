import { useMemo } from 'react'
import { CHART_COLORS, formatCount, formatPercent } from './types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


export interface BarDatum {
  key: string
  label: string
  hint?: string | null
  value: number
  color?: string | null
}

interface BarListProps {
  items: BarDatum[]
  activeKey?: string | null
  selectedKey?: string | null
  onSelect?: (key: string | null) => void
  onHover?: (key: string | null) => void
  ariaLabel: string
  /** 是否按数值降序排列（默认排序） */
  sorted?: boolean
}

/** 横向条形列表：与环形图共用 key，实现点击 / hover 联动。 */
export function BarList({
  items,
  activeKey = null,
  selectedKey = null,
  onSelect,
  onHover,
  ariaLabel,
  sorted = true,
}: BarListProps) {
  const { locale } = useI18n()
  const rows = useMemo(() => {
    const list = items.map((item, index) => ({
      ...item,
      color: item.color || CHART_COLORS[index % CHART_COLORS.length],
      value: Math.max(0, item.value || 0),
    }))
    return sorted ? [...list].sort((a, b) => b.value - a.value) : list
  }, [items, sorted])

  const total = rows.reduce((acc, row) => acc + row.value, 0)
  const max = rows.reduce((acc, row) => Math.max(acc, row.value), 0)

  return (
    <ul aria-label={t(ariaLabel)} className="flex flex-col gap-1">
      {t(rows.map((row, index) => {
        const isSelected = row.key === selectedKey
        const isActive = row.key === activeKey
        const dimmed = activeKey !== null && !isActive
        const width = max > 0 ? (row.value / max) * 100 : 0
        const percent = total > 0 ? (row.value / total) * 100 : 0
        return (
          <li key={row.key}>
            <button
              type="button"
              aria-pressed={isSelected}
              aria-label={`${t(row.label)}: ${formatCount(row.value)} (${formatPercent(percent)})`}
              onClick={() => onSelect?.(isSelected ? null : row.key)}
              onMouseEnter={() => onHover?.(row.key)}
              onMouseLeave={() => onHover?.(null)}
              onFocus={() => onHover?.(row.key)}
              onBlur={() => onHover?.(null)}
              className={`w-full rounded-xl border px-3 py-2.5 text-left transition-colors ${
                isActive
                  ? 'border-pine-600 bg-pine-50'
                  : 'border-transparent hover:border-sand-300 hover:bg-sand-50'
              }`}
            >
              <span className="flex items-baseline gap-3">
                <span className="w-5 shrink-0 font-mono text-[11px] tabular-nums text-ink-300">
                  {t(String(index + 1).padStart(2, '0'))}
                </span>
                <span className={`text-sm font-medium ${dimmed ? 'text-ink-400' : 'text-ink'}`}>
                  {t(row.label)}
                </span>
                {t(locale === 'zh' && row.hint ? (
                  <span className="truncate text-xs text-ink-300">{row.hint}</span>
                ) : null)}
                <span className="ml-auto shrink-0 font-mono text-sm tabular-nums text-ink">
                  {t(formatCount(row.value))}
                </span>
                <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums text-ink-400">
                  {t(formatPercent(percent))}
                </span>
              </span>
              <span className="mt-2 block h-1.5 w-full overflow-hidden rounded-full bg-sand-200">
                <span
                  className="block h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${width}%`,
                    backgroundColor: row.color,
                    opacity: dimmed ? 0.35 : 1,
                  }}
                />
              </span>
            </button>
          </li>
        )
      }))}
    </ul>
  )
}
