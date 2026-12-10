/** 训练可视化：纯 SVG 折线图、混淆矩阵热力图与逐类指标表（不引入图表库）。 */
import { Fragment } from 'react'
import { formatMetric } from './data-format'
import type { PerClassMetric } from './model-types'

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
  const width = 640
  const pad = { top: 14, right: 16, bottom: 26, left: 52 }
  const plotW = width - pad.left - pad.right
  const plotH = height - pad.top - pad.bottom

  const numbers = series.flatMap((item) =>
    item.values.filter((value): value is number => typeof value === 'number'),
  )
  if (!numbers.length) {
    return <p className="py-6 text-center text-xs text-ink-400">暂无数据</p>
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
        {series.map((item) => (
          <span key={item.key} className="inline-flex items-center gap-1.5 text-xs text-ink-500">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: item.color }}
              aria-hidden="true"
            />
            {item.label}
          </span>
        ))}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
        role="img"
        aria-label="训练曲线"
        preserveAspectRatio="xMidYMid meet"
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={yAt(tick)}
              y2={yAt(tick)}
              stroke="#DCD7C6"
              strokeDasharray="3 3"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <text
              x={pad.left - 6}
              y={yAt(tick) + 3}
              textAnchor="end"
              fontSize={10}
              fill="#93A6A0"
              fontFamily="JetBrains Mono, monospace"
            >
              {format(tick)}
            </text>
          </g>
        ))}
        {xLabels.map((label, index) =>
          index % labelStep === 0 || index === xLabels.length - 1 ? (
            <text
              key={`${label}-${index}`}
              x={xAt(index)}
              y={height - 8}
              textAnchor="middle"
              fontSize={10}
              fill="#93A6A0"
              fontFamily="JetBrains Mono, monospace"
            >
              {label}
            </text>
          ) : null,
        )}
        {series.map((item) => {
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
              {points.map((point, index) => (
                <circle key={index} cx={point.x} cy={point.y} r={2.5} fill={item.color} />
              ))}
            </g>
          )
        })}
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
        {labels.map((label) => (
          <div
            key={`head-${label}`}
            className="truncate px-1 text-center text-[11px] text-ink-400"
            title={`预测 ${label}`}
          >
            预测 {label}
          </div>
        ))}
        {matrix.map((row, rowIndex) => (
          <Fragment key={`row-${labels[rowIndex] ?? rowIndex}`}>
            <div
              className="flex items-center justify-end truncate pr-2 text-[11px] text-ink-400"
              title={`真实 ${labels[rowIndex] ?? rowIndex}`}
            >
              真实 {labels[rowIndex] ?? rowIndex}
            </div>
            {row.map((value, colIndex) => {
              const ratio = value / max
              return (
                <div
                  key={`cell-${rowIndex}-${colIndex}`}
                  title={`真实 ${labels[rowIndex] ?? rowIndex} → 预测 ${
                    labels[colIndex] ?? colIndex
                  }：${value}`}
                  className="flex h-10 items-center justify-center rounded-lg border border-sand-300/60 font-mono text-xs tabular-nums"
                  style={{
                    backgroundColor: `rgba(22, 102, 89, ${0.06 + ratio * 0.74})`,
                    color: ratio > 0.55 ? '#FBFAF6' : '#132823',
                  }}
                >
                  {value}
                </div>
              )
            })}
          </Fragment>
        ))}
      </div>
    </div>
  )
}

export function PerClassTable({ rows }: { rows: PerClassMetric[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-sm">
        <thead>
          <tr className="border-b border-sand-300/70 text-left text-xs uppercase tracking-wide text-ink-400">
            <th className="py-2 pr-3 font-medium">类别</th>
            <th className="px-3 py-2 font-medium">精确率</th>
            <th className="px-3 py-2 font-medium">召回率</th>
            <th className="px-3 py-2 font-medium">F1</th>
            <th className="py-2 pl-3 text-right font-medium">样本数</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-sand-200">
          {rows.map((row) => (
            <tr key={row.label}>
              <td className="py-2 pr-3 font-medium text-ink">{row.label}</td>
              <td className="px-3 py-2 font-mono tabular-nums text-ink-500">
                {formatMetric(row.precision)}
              </td>
              <td className="px-3 py-2 font-mono tabular-nums text-ink-500">
                {formatMetric(row.recall)}
              </td>
              <td className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums text-ink-500">
                    {formatMetric(row.f1)}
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
                {row.support}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
