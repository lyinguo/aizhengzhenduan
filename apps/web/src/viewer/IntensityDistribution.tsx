import { useState } from 'react'
import { Button, EmptyState, Modal } from '../components/ui'
import { t, useI18n } from '../lib/i18n'
import { formatInt, formatPercentValue } from './format'
import type { IntensityRange, ResultSummary } from './types'

const COLORS = ['#17212b', '#475569', '#94a3b8', '#cbd5e1', '#f1f5f9']

/** Counts come from the saved prediction, never from the screenshot or overlay opacity. */
export default function IntensityDistribution({ summary, selected, onSelect, kind = 'luminance' }: { summary: ResultSummary; selected: IntensityRange | null; onSelect: (range: IntensityRange) => void; kind?: 'luminance' | 'heatmap' }) {
  useI18n()
  const [open, setOpen] = useState(false)
  const scalar = kind === 'heatmap'
  const byArea = scalar && !!summary.direct_inputs
  const counts: number[] = summary.intensity_histogram?.counts || []
  const rows: Array<{ label: string; low: number; high: number; pixels: number; percent: number }> = summary.intensity_distribution || []
  if (counts.length !== 256 || !rows.length) return <EmptyState title={t(scalar ? '暂无热图数值分布' : '暂无亮度分布')} description={t('请重试统计；不会用示例分布代替保存结果。')} />
  const max = Math.max(1, ...counts)
  const bands = <div className="space-y-2">{rows.map((row, index) => <button type="button" key={row.label}
    aria-pressed={selected?.low === row.low && selected?.high === row.high} onClick={() => onSelect({ low: row.low, high: row.high })}
    className={`block w-full rounded-lg border p-2 text-left ${selected?.low === row.low && selected?.high === row.high ? 'border-pine-600 bg-pine-50' : 'border-sand-300/70 hover:border-pine-600'}`}>
    <div className="flex items-center justify-between gap-2 text-xs"><span>{row.label}</span><span className="font-mono tabular-nums">{row.percent > 0 && row.percent < 0.01 ? '<0.01%' : formatPercentValue(row.percent, 2)}</span></div>
    <div className="my-1 h-2 overflow-hidden rounded bg-sand-200"><div className="h-full border border-slate-400/40" style={{ width: `${Math.min(100, row.percent)}%`, background: COLORS[index] }} /></div>
    <p className="text-right font-mono text-[11px] text-ink-500">{formatInt(row.pixels)} {t(scalar && !byArea ? '网格' : '像素')}</p>
  </button>)}</div>
  return <section className="space-y-3" aria-label={t(scalar ? '热图原始数值分布' : '结果亮度分布')}>
    <h3 className="text-sm font-semibold">{t(scalar ? '热图原始数值分布' : '结果亮度分布')}</h3>
    <p className="text-xs text-ink-500">{t(byArea ? '热图像素（含零值）' : scalar ? '已保存热图网格（含零值）' : '有效预测像素')} <span className="font-mono">{formatInt(summary.intensity_sampled_pixels)}</span></p>
    {bands}
    <p className="text-[11px] text-ink-500">{t('点击分段仅显示该范围，再次点击恢复全部。')}</p>
    <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t(scalar ? '查看完整热图数值分布' : '查看完整亮度分布')}</Button>
    <p className="text-[11px] text-ink-500">{t(byArea ? '每片只有一个分数。占比按热图像素面积统计，含背景零值。' : scalar ? '统计来自保存的0至255原始热图网格，包含零值；颜色、透明度和页面截图不参与统计。零值可能包含空白或未分类网格。' : '保存预测图的8位亮度，透明和未分析区域不计入；不是阳性率或临床概率。')}</p>
    <Modal open={open} onClose={() => setOpen(false)} title={t(scalar ? '完整热图数值分布' : '完整亮度分布')} size="lg">
      <p className="mb-3 text-xs">{t(byArea ? '热图像素（含零值）' : scalar ? '已保存热图网格（含零值）' : '有效预测像素')} {formatInt(summary.intensity_sampled_pixels)} · {t(scalar ? '平均原始数值' : '平均亮度')} {summary.intensity_mean == null ? '—' : Number(summary.intensity_mean).toFixed(2)}</p>
      <svg role="img" aria-label={t(scalar ? '0至255热图原始数值直方图' : '0至255亮度直方图')} viewBox="0 0 256 84" className="h-44 w-full rounded-lg bg-white" preserveAspectRatio="none">
        {counts.map((count, index) => <rect key={index} x={index} y={80 - count * 78 / max} width="1" height={count * 78 / max} fill="var(--lamina-primary)" />)}
        <line x1="0" y1="80" x2="256" y2="80" stroke="#94a3b8" strokeWidth="0.3" />
      </svg>
      <div className="mb-4 flex justify-between font-mono text-xs"><span>0</span><span>127</span><span>255</span></div>
      {bands}
      <p className="mt-3 text-xs text-ink-500">{t(byArea ? '柱高表示该分数覆盖的热图像素数量。' : scalar ? '直方图包含全部256个原始值，柱高为热图网格数量；五段占比共用已保存网格分母，不能当作癌症阳性率。' : '直方图包含全部256个亮度值，柱高为像素数量；五段占比共用有效预测像素分母。')}</p>
    </Modal>
  </section>
}
