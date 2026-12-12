import React, { useMemo, useState } from 'react'
import { formatCount, formatPercent, pickColor } from './types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


export interface DonutDatum {
  key: string
  label: string
  value: number
  color?: string | null
  hint?: string | null
}

interface DonutChartProps {
  items: DonutDatum[]
  /** 当前高亮项（hover 优先于选中） */
  activeKey?: string | null
  /** 已选中项：选中扇区向外偏移 */
  selectedKey?: string | null
  onSelect?: (key: string | null) => void
  onHover?: (key: string | null) => void
  ariaLabel: string
  centerLabel?: string
  centerValue?: string
  centerHint?: string
}

const VIEW = 240
const CENTER = VIEW / 2
const R_OUT = 104
const R_IN = 68
const OFFSET = 6

function polar(radius: number, angle: number): [number, number] {
  return [CENTER + radius * Math.cos(angle), CENTER + radius * Math.sin(angle)]
}

function annularPath(start: number, end: number): string {
  const sweep = end - start
  if (sweep <= 0) return ''
  if (sweep >= Math.PI * 2 - 1e-6) {
    const mid = start + Math.PI
    const [ox1, oy1] = polar(R_OUT, start)
    const [ox2, oy2] = polar(R_OUT, mid)
    const [ix1, iy1] = polar(R_IN, start)
    const [ix2, iy2] = polar(R_IN, mid)
    return [
      `M ${ox1} ${oy1}`,
      `A ${R_OUT} ${R_OUT} 0 1 1 ${ox2} ${oy2}`,
      `A ${R_OUT} ${R_OUT} 0 1 1 ${ox1} ${oy1}`,
      `M ${ix1} ${iy1}`,
      `A ${R_IN} ${R_IN} 0 1 0 ${ix2} ${iy2}`,
      `A ${R_IN} ${R_IN} 0 1 0 ${ix1} ${iy1}`,
      'Z',
    ].join(' ')
  }
  const largeArc = sweep > Math.PI ? 1 : 0
  const [ox1, oy1] = polar(R_OUT, start)
  const [ox2, oy2] = polar(R_OUT, end)
  const [ix1, iy1] = polar(R_IN, start)
  const [ix2, iy2] = polar(R_IN, end)
  return [
    `M ${ox1} ${oy1}`,
    `A ${R_OUT} ${R_OUT} 0 ${largeArc} 1 ${ox2} ${oy2}`,
    `L ${ix2} ${iy2}`,
    `A ${R_IN} ${R_IN} 0 ${largeArc} 0 ${ix1} ${iy1}`,
    'Z',
  ].join(' ')
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** 纯 SVG 环形图：扇区可点击、可聚焦，hover / 选中态由父组件控制以便与列表联动。 */
export function DonutChart({
  items,
  activeKey = null,
  selectedKey = null,
  onSelect,
  onHover,
  ariaLabel,
  centerLabel,
  centerValue,
  centerHint,
}: DonutChartProps) {
  useI18n()
  const [focusKey, setFocusKey] = useState<string | null>(null)

  const { segments, total } = useMemo(() => {
    const sum = items.reduce((acc, item) => acc + Math.max(0, item.value || 0), 0)
    let cursor = -Math.PI / 2
    const built = items.map((item, index) => {
      const value = Math.max(0, item.value || 0)
      const fraction = sum > 0 ? value / sum : 0
      const start = cursor
      const end = cursor + fraction * Math.PI * 2
      cursor = end
      return {
        item,
        value,
        fraction,
        start,
        end,
        mid: (start + end) / 2,
        color: pickColor(index, item.color),
      }
    })
    return { segments: built, total: sum }
  }, [items])

  const active = segments.find((segment) => segment.item.key === activeKey) || null

  return (
    <svg
      viewBox={`0 0 ${VIEW} ${VIEW}`}
      role="group"
      aria-label={t(ariaLabel)}
      className="h-auto w-full max-w-[320px] select-none"
    >
      <title>{t(ariaLabel)}</title>
      <circle
        cx={CENTER}
        cy={CENTER}
        r={R_OUT + 10}
        fill="none"
        stroke="var(--lamina-border)"
        strokeWidth={1}
        strokeDasharray="2 5"
      />
      {t(segments.map((segment) => {
        const d = annularPath(segment.start, segment.end)
        if (!d) return null
        const key = segment.item.key
        const isSelected = key === selectedKey
        const isActive = key === activeKey
        const isFocused = key === focusKey
        const dx = isSelected ? Math.cos(segment.mid) * OFFSET : 0
        const dy = isSelected ? Math.sin(segment.mid) * OFFSET : 0
        const dimmed = activeKey !== null && !isActive
        const percent = formatPercent(segment.fraction * 100)
        return (
          <g key={key} transform={`translate(${dx} ${dy})`}>
            <path
              d={d}
              fill={segment.color}
              fillRule="evenodd"
              stroke={isFocused ? 'var(--lamina-ink)' : 'var(--lamina-surface)'}
              strokeWidth={isFocused ? 2.5 : 1.5}
              opacity={dimmed ? 0.32 : 1}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={`${t(segment.item.label)}: ${formatCount(segment.value)} (${percent})`}
              className="cursor-pointer outline-none transition-opacity duration-150"
              onClick={() => onSelect?.(isSelected ? null : key)}
              onKeyDown={(event: React.KeyboardEvent<SVGPathElement>) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelect?.(isSelected ? null : key)
                }
              }}
              onMouseEnter={() => onHover?.(key)}
              onMouseLeave={() => onHover?.(null)}
              onFocus={() => {
                setFocusKey(key)
                onHover?.(key)
              }}
              onBlur={() => {
                setFocusKey(null)
                onHover?.(null)
              }}
            />
          </g>
        )
      }))}
      <text
        x={CENTER}
        y={CENTER - 16}
        textAnchor="middle"
        className="fill-ink-400 text-[11px]"
      >
        {t(truncate(active ? active.item.label : centerLabel || '', 12))}
      </text>
      <text
        x={CENTER}
        y={CENTER + 12}
        textAnchor="middle"
        className="fill-ink text-[28px] font-semibold"
        style={{ fontVariantNumeric: 'tabular-nums' }}
      >
        {t(active ? formatCount(active.value) : centerValue || formatCount(total))}
      </text>
      <text x={CENTER} y={CENTER + 32} textAnchor="middle" className="fill-ink-300 text-[11px]">
        {t(active ? formatPercent(active.fraction * 100) : centerHint || '')}
      </text>
    </svg>
  )
}
