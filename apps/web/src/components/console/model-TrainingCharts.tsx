/** 训练可视化：纯 SVG 折线图、混淆矩阵热力图与逐类指标表（不引入图表库）。 */
import { Fragment } from 'react'
import { formatMetric } from './data-format'
import type { PerClassMetric } from './model-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


export interface ChartSeries {
  key: string
  label: string
  color: string
  values: (number | null | undefined)[]
}

export function LineChart({
  series,
  xLabels,
  yFormat,
  height = 190,
}: {
  series: ChartSeries[]
  xLabels: string[]
  yFormat?: (value: number) => string
  height?: number
}) {
  useI18n()
  const width = 640
  const pad = { top: 14, right: 16, bottom: 26, left: 52 }
  const plotW = width - pad.left - pad.right
  const plotH = height - pad.top - pad.bottom

  const numbers = series.flatMap((item) =>
    item.values.filter((value): value is number => typeof value === 'number'),
  )
  if (!numbers.length) {
    return <p className="py-6 text-center text-xs text-ink-400">{t("暂无数据")}</p>
  }

  let min = Math.min(...numbers)
  let max = Math.max(...numbers)
  if (min === max) {
    min -= 0.5
    max += 0.5
  }
  const span = max - min
  const yMin = min - span * 0.1
  const yMax = max + span * 0.1
  const count = Math.max(xLabels.length, ...series.map((item) => item.values.length), 2)

  const xAt = (index: number) => pad.left + (index / (count - 1)) * plotW
  const yAt = (value: number) => pad.top + plotH - ((value - yMin) / (yMax - yMin)) * plotH

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => yMin + (yMax - yMin) * ratio)
  const labelStep = Math.max(1, Math.ceil(xLabels.length / 6))
  const format = yFormat ?? ((value: number) => value.toFixed(3))

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-3">
        {t(series.map((item) => (
          <span key={item.key} className="inline-flex items-center gap-1.5 text-xs text-ink-500">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: item.color }}
              aria-hidden="true"
            />
            {t(item.label)}
          </span>
        )))}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
        role="img"
        aria-label={t("训练曲线")}
        preserveAspectRatio="xMidYMid meet"
      >
        {t(ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={yAt(tick)}
              y2={yAt(tick)}
              stroke="var(--lamina-border)"
              strokeDasharray="3 3"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <text
              x={pad.left - 6}
              y={yAt(tick) + 3}
              textAnchor="end"
              fontSize={10}
              fill="var(--lamina-muted)"
              fontFamily="JetBrains Mono, monospace"
            >
              {t(format(tick))}
            </text>
          </g>
        )))}
        {t(xLabels.map((label, index) =>
          index % labelStep === 0 || index === xLabels.length - 1 ? (
            <text
              key={`${label}-${index}`}
              x={xAt(index)}
              y={height - 8}
              textAnchor="middle"
              fontSize={10}
              fill="var(--lamina-muted)"
              fontFamily="JetBrains Mono, monospace"
            >
              {t(label)}
            </text>
          ) : null,
        ))}
        {t(series.map((item) => {
          const points = item.values
            .map((value, index) =>
              typeof value === 'number' ? { x: xAt(index), y: yAt(value) } : null,
            )
            .filter((point): point is { x: number; y: number } => point !== null)
          if (!points.length) return null
          const path = points
            .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`)
            .join(' ')
          return (
            <g key={item.key}>
              <path
                d={path}
                fill="none"
                stroke={item.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
              {t(points.map((point, index) => (
                <circle key={index} cx={point.x} cy={point.y} r={2.5} fill={item.color} />
              )))}
            </g>
          )
        }))}
      </svg>
    </div>
  )
}

export function ConfusionMatrix({
  matrix,
  labels,
}: {
  matrix: number[][]
  labels: string[]
}) {
  useI18n()
  const max = Math.max(1, ...matrix.flat())
  return (
    <div className="overflow-x-auto">
      <div
        className="grid min-w-[320px] gap-1"
        style={{
          gridTemplateColumns: `minmax(72px, auto) repeat(${labels.length}, minmax(48px, 1fr))`,
        }}
      >
        <div />
        {t(labels.map((label) => (
          <div
            key={`head-${label}`}
            className="truncate px-1 text-center text-[11px] text-ink-400"
            title={t(`预测 ${label}`)}
          >
            {t("预测")}{t(label)}
          </div>
        )))}
        {t(matrix.map((row, rowIndex) => (
          <Fragment key={`row-${labels[rowIndex] ?? rowIndex}`}>
            <div
              className="flex items-center justify-end truncate pr-2 text-[11px] text-ink-400"
              title={t(`真实 ${labels[rowIndex] ?? rowIndex}`)}
            >
              {t("真实")}{t(labels[rowIndex] ?? rowIndex)}
            </div>
            {t(row.map((value, colIndex) => {
              const ratio = value / max
              return (
                <div
                  key={`cell-${rowIndex}-${colIndex}`}
                  title={t(`真实 ${labels[rowIndex] ?? rowIndex} → 预测 ${
                    labels[colIndex] ?? colIndex
                  }：${value}`)}
                  className="flex h-10 items-center justify-center rounded-lg border border-sand-300/60 font-mono text-xs tabular-nums"
                  style={{
                    backgroundColor: `color-mix(in srgb, var(--lamina-primary) ${6 + ratio * 50}%, white)`,
                    color: 'var(--lamina-ink)',
                  }}
                >
                  {t(value)}
                </div>
              )
            }))}
          </Fragment>
        )))}
      </div>
    </div>
  )
}

export function PerClassTable({ rows }: { rows: PerClassMetric[] }) {
  useI18n()
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-sm">
        <thead>
          <tr className="border-b border-sand-300/70 text-left text-xs uppercase tracking-wide text-ink-400">
            <th className="py-2 pr-3 font-medium">{t("类别")}</th>
            <th className="px-3 py-2 font-medium">{t("精确率")}</th>
            <th className="px-3 py-2 font-medium">{t("召回率")}</th>
            <th className="px-3 py-2 font-medium">F1</th>
            <th className="py-2 pl-3 text-right font-medium">{t("样本数")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-sand-200">
          {t(rows.map((row) => (
            <tr key={row.label}>
              <td className="py-2 pr-3 font-medium text-ink">{t(row.label)}</td>
              <td className="px-3 py-2 font-mono tabular-nums text-ink-500">
                {t(formatMetric(row.precision))}
              </td>
              <td className="px-3 py-2 font-mono tabular-nums text-ink-500">
                {t(formatMetric(row.recall))}
              </td>
              <td className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums text-ink-500">
                    {t(formatMetric(row.f1))}
                  </span>
                  <span className="h-1.5 w-16 overflow-hidden rounded-full bg-sand-200">
                    <span
                      className="block h-full rounded-full bg-pine-600"
                      style={{ width: `${Math.round(Math.max(0, Math.min(1, row.f1)) * 100)}%` }}
                    />
                  </span>
                </div>
              </td>
              <td className="py-2 pl-3 text-right font-mono tabular-nums text-ink-400">
                {t(row.support)}
              </td>
            </tr>
          )))}
        </tbody>
      </table>
    </div>
  )
}
