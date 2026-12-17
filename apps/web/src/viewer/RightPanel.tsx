/** 右侧面板：图层 / 分布统计 / ROI 区域 / AI 解读 / 分析（项目模式）。 */
import { useState } from 'react'
import { ChevronRight, Eraser, Maximize2, BookmarkPlus } from 'lucide-react'
import { Button, EmptyState, Input, Tabs, ErrorNotice, Spinner, type TabItem } from '../components/ui'
import { MAX_NUCLEI } from './nucleiSelection'
import { taskNotices } from './analysisNotices'
import ProjectPanel from './ProjectPanel'
import ResultStorage from './ResultStorage'
import ReportPanel from './ReportPanel'
import IntensityDistribution from './IntensityDistribution'
import type { HistoryEntry } from './resultSelection'
import { analysisName, modelLabel, slideLabel } from '../lib/clinicalPresentation'
import { isAnalysisBusy } from './analysisRequest'
import { resultLegend, statisticClassKey } from './layerSelection'
import {
  deviceLabel,
  formatAreaMm2,
  formatInt,
  formatMicrons,
  formatPercent,
  formatPercentValue,
} from './format'
import {
  isNucleiVector,
  isSimilarVector,
  type AnnotationItem,
  type Interpretation,
  type JobBrief,
  type JobCreate,
  type JobKindItem,
  type JobResult,
  type IntensityRange,
  type LegendItem,
  type OverlayManifest,
  type PanelTab,
  type RoiRect,
  type ShowcaseModel,
  type VectorPayload,
  type ViewerMode,
  type ViewerSlide,
  type ViewerSource,
} from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface RightPanelProps {
  scrollRef?: React.Ref<HTMLDivElement>
  source: ViewerSource | null
  statsLoading: boolean
  statsError: unknown
  onRetryStats: () => void
  tab: PanelTab
  onTabChange: (tab: PanelTab) => void
  mode: ViewerMode
  slide: ViewerSlide
  model: ShowcaseModel | null
  results: JobResult[]
  result: JobResult | null
  overlay: OverlayManifest | null
  visibleClasses: string[]
  onToggleClass: (key: string) => void
  onSelectClass: (key: string) => void
  intensityRange: IntensityRange | null
  onSelectIntensity: (range: IntensityRange) => void
  onResetFilters: () => void
  opacity: number
  onOpacityChange: (value: number) => void
  vector: VectorPayload | null
  vectorLoading: boolean
  roi: RoiRect | null
  onClearRoi: () => void
  onFitRoi: () => void
  onLocateEvidence?: (geometry: Record<string, number>, kind: string) => void
  interpretation: Interpretation | null
  interpreting: boolean
  interpretationError: unknown
  onInterpret: () => void
  kinds: JobKindItem[]
  history: HistoryEntry[]
  onSelectResult: (id: string) => void
  onCreateJob: (body: JobCreate) => void
  creatingJob: boolean
  pendingJob: JobBrief | null
  annotations: AnnotationItem[]
  onSaveAnnotation?: (label: string) => void
  canDeleteAnnotation?: (annotation: AnnotationItem) => boolean
  onDeleteAnnotation: (id: string) => void
  onSelectAnnotation: (bounds: RoiRect) => void
  savingAnnotation: boolean
  onExportJob: () => void
  exporting: boolean
  onCollapse?: () => void
}

function describeScope(result: JobResult): string {
  const scope = result.summary?.scope as Record<string, any> | undefined
  if (!scope || scope.type === 'whole_slide') return '整张切片'
  const geometry = scope.geometry as Record<string, number> | undefined
  if (geometry && geometry.min_x !== undefined) {
    return `矩形 (${Math.round(geometry.min_x)}, ${Math.round(geometry.min_y)}) → (${Math.round(
      geometry.max_x,
    )}, ${Math.round(geometry.max_y)})`
  }
  return String(scope.type)
}

function StatRow({ label, value }: { label: string; value: string }) {
  useI18n()
  return (
    <div className="flex items-baseline justify-between gap-2 py-1">
      <span className="text-xs text-ink-500">{t(label)}</span>
      <span className="font-mono text-xs tabular-nums text-ink">{/[\u3400-\u9fff]/.test(value) ? t(value) : value}</span>
    </div>
  )
}

function LegendRow({
  item,
  checked,
  disabled,
  onToggle,
}: {
  item: LegendItem
  checked: boolean
  disabled?: boolean
  onToggle: () => void
}) {
  useI18n()
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 hover:bg-sand-200/60">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
        aria-label={t(`显示类别 ${item.label}`)}
        className="h-3.5 w-3.5 rounded border-sand-300 text-pine-600"
      />
      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: item.color }} aria-hidden="true" />
      <span className="flex-1 truncate text-xs text-ink">{t(item.label)}</span>
      <span className="font-mono text-[10px] text-ink-400">{t(item.key)}</span>
    </label>
  )
}

function LayersTab({
  result,
  overlay,
  visibleClasses,
  onToggleClass,
  opacity,
  onOpacityChange,
  vector,
  vectorLoading,
  mode,
}: {
  result: JobResult | null
  overlay: OverlayManifest | null
  visibleClasses: string[]
  onToggleClass: (key: string) => void
  opacity: number
  onOpacityChange: (value: number) => void
  vector: VectorPayload | null
  vectorLoading: boolean
  mode: ViewerMode
}) {
  useI18n()
  if (!result) return null

  const isHeatmap = overlay?.type === 'heatmap'
  const nuclei = isNucleiVector(vector) ? vector : null
  const similar = isSimilarVector(vector) ? vector : null

  return (
    <div className="space-y-4">
      {t(overlay ? (
        <>
          <div>
            <p className="lamina-label">{t("图例与类别")}</p>
            <div className="space-y-0.5">
              {t(overlay.legend.map((item) => (
                <LegendRow
                  key={item.key}
                  item={item}
                  checked={visibleClasses.includes(item.key)}
                  disabled={isHeatmap}
                  onToggle={() => onToggleClass(item.key)}
                />
              )))}
            </div>
            {t(isHeatmap ? (
              <p className="mt-1 text-[11px] leading-relaxed text-ink-400">
                {t("热图为连续模型分数，不按类别筛选；0至255表示保存的原始分数。")}</p>
            ) : null)}
            {t(overlay.ramp?.length ? (
              <div className="mt-2">
                <div
                  className="h-2 w-full rounded-full"
                  style={{
                    background: `linear-gradient(90deg, ${overlay.ramp
                      .map(([position, color]) => `${color} ${Math.round((position / 255) * 100)}%`)
                      .join(', ')})`,
                  }}
                  aria-label={t("热图色带")}
                />
                <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-400">
                  <span>0</span>
                  <span>{t("模型分数")}</span>
                  <span>255</span>
                </div>
              </div>
            ) : null)}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="overlay-opacity" className="lamina-label mb-0">
                {t("透明度")}</label>
              <span className="font-mono text-xs tabular-nums text-ink">{t(opacity)}%</span>
            </div>
            <input
              id="overlay-opacity"
              type="range"
              min={0}
              max={100}
              step={1}
              value={opacity}
              onChange={(event) => onOpacityChange(Number(event.target.value))}
              aria-label={t("叠加层透明度")}
              className="mt-1 w-full accent-pine-600"
            />
          </div>

          <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
            <p className="lamina-label">{t("叠加层信息")}</p>
            <StatRow label={t("类型")} value={overlay.type === 'rgb' || overlay.type === 'image' ? t('RGB 图像') : overlay.type} />
            <StatRow label={t("分析层 a")} value={String(overlay.analysis_level ?? overlay.max_level)} />

            <StatRow label={t("网格尺寸")} value={`${overlay.width}×${overlay.height}`} />
            <StatRow label={t("瓦片")} value={`${overlay.tile_size}px`} />
            <StatRow label={t("设备")} value={deviceLabel(result.device)} />
          </div>
        </>
      ) : null)}

      {t(vectorLoading ? <p className="text-xs text-ink-400">{t("矢量产物加载中…")}</p> : null)}

      {t(nuclei ? (
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">{t("细胞核实例")}</p>
          <StatRow label={t(nuclei.tiled ? '视野加载数' : '实例数')} value={formatInt(nuclei.instances.length)} />
          {t(nuclei.sampled || nuclei.instances.length > MAX_NUCLEI ? (
            <p className="py-1 text-[11px] leading-relaxed text-coral-600">
              {t('完整实例已保存，每个视野最多绘制')}{MAX_NUCLEI}{t('个轮廓；放大后会显示该区域的其他实例。')}</p>
          ) : null)}
          <div className="mt-1 space-y-0.5">
            {t(nuclei.types.map((type) => (
              <div key={type.key} className="flex items-center gap-2 py-0.5">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: type.color }} aria-hidden="true" />
                <span className="flex-1 text-xs text-ink">{t(type.label)}</span>
                <span className="font-mono text-[11px] tabular-nums text-ink-400">
                  {t(formatInt(nuclei.instances.filter((instance) => instance.type === type.key).length))}
                </span>
              </div>
            )))}
          </div>
        </div>
      ) : null)}

      {t(similar ? (
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">{t("相似图块")}</p>
          <StatRow label={t("匹配数")} value={formatInt(similar.matches.length)} />
          <p className="pt-1 text-[11px] leading-relaxed text-ink-400">
            {t("点击画布上的图块可平滑缩放到该位置；橙色虚线框为查询 ROI。")}</p>
        </div>
      ) : null)}

      {t(!overlay && !nuclei && !similar && !vectorLoading ? (
        <p className="text-xs leading-relaxed text-ink-400">{t("该结果没有叠加层或矢量产物。")}</p>
      ) : null)}
    </div>
  )
}

function StatsTab({ result, visibleClasses, onSelectClass, intensityRange, onSelectIntensity }: {
  result: JobResult | null; visibleClasses: string[]; onSelectClass: (key: string) => void
  intensityRange: IntensityRange | null; onSelectIntensity: (range: IntensityRange) => void
}) {
  useI18n()
  if (!result || !result.summary) {
    return <EmptyState title={t("暂无统计数据")} description={t("当前模型没有已发布的结果摘要。")} />
  }
  const summary = result.summary
  const kind = result.kind
  if (summary.statistics_unavailable) {
    return <EmptyState title={t('当前范围没有完整分析证据')} description={t('选区没有可用的已保存结果。')} />
  }

  if (kind === 'virtual_her2' || kind === 'virtual_shg') return <div className="space-y-3">
    <IntensityDistribution key={result.job_id} summary={summary} selected={intensityRange} onSelect={onSelectIntensity} />
    <details className="text-xs text-ink-500"><summary className="cursor-pointer">{t('计算详情')}</summary>
    <StatRow label={t('原任务输出像素')} value={formatInt(summary.output_pixels)} />
    <StatRow label={t('耗时')} value={`${summary.elapsed_seconds}s`} />
    <p className="break-all text-[11px] text-ink-500">SHA-256: {summary.model?.weights_sha256}</p>
    </details>
  </div>

  if (kind === 'tissue_mask') {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">{t("组织前景")}</p>
          <StatRow label={t("覆盖率")} value={formatPercent(summary.coverage)} />
          <StatRow label={t("组织像素")} value={formatInt(summary.tissue_pixels)} />
          <StatRow label={t("有效像素")} value={formatInt(summary.valid_pixels)} />
          <StatRow label={t("分析网格")} value={`${summary.grid?.width}×${summary.grid?.height}`} />
          <StatRow label={t("下采样")} value={summary.downsample ? `${summary.downsample}×` : '—'} />
          <StatRow label={t("耗时")} value={summary.elapsed_seconds ? `${summary.elapsed_seconds}s` : '—'} />
        </div>
        <p className="text-[11px] leading-relaxed text-ink-400">{t(summary.note)}</p>
      </div>
    )
  }

  if (kind === 'tissue_semantic' || kind === 'tumor_heatmap' || kind === 'lung_segmentation' || kind === 'fine_tissue') {
    const distribution = (kind === 'tumor_heatmap' && summary.intensity_distribution
      ? summary.intensity_distribution.map((row: { label: string; pixels: number; percent: number }, index: number) =>
        ({ ...row, cells: row.pixels, color: ['#22c55e', '#60a5fa', '#facc15', '#fb923c', '#dc2626'][index] }))
      : summary.distribution || []) as Array<{
      label: string
      cells: number
      percent: number
      color: string
      key?: string
      low?: number
      high?: number
    }>
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">{modelLabel(kind, result.model_identity, t)}</p>
          {summary.direct_inputs && <StatRow label={t('整片推理分片数')} value={formatInt(summary.direct_inputs.model_inputs)} />}
          {summary.direct_inputs && (kind === 'tumor_heatmap' || kind === 'tissue_semantic') &&
            <p className="mt-1 text-xs text-ink-600">{t('每片只判断一次。图层像素用于显示，增加片数或框选局部可查看更细的分布。')}</p>}
          {kind !== 'tumor_heatmap' && <StatRow label={t(summary.direct_inputs ? '已分类图层像素' : kind === 'lung_segmentation' ? '已分类标签像素' : kind === 'fine_tissue' ? '已分类图块' : '组织网格')} value={formatInt(summary.tissue_cells)} />}
          <StatRow label={t(summary.direct_inputs ? (kind === 'tumor_heatmap' ? '热图像素（含零值）' : '图层像素') : kind === 'tumor_heatmap' ? '已保存热图网格（含零值）' : kind === 'lung_segmentation' ? '有效标签像素' : kind === 'fine_tissue' ? '有效图块' : '有效网格')} value={formatInt(summary.valid_cells)} />
          {t(kind === 'tumor_heatmap' ? (
            <StatRow
              label={t(summary.direct_inputs ? '高分区域占比（原始值≥128）' : '高分网格占比（原始值≥128）')}
              value={formatPercent(summary.positive_fraction)}
            />
          ) : null)}
        </div>

        {kind === 'tumor_heatmap' && <section className="rounded-xl border border-sand-300/70 bg-white px-3 py-2" aria-label={t('热图来源与数值定义')}>
          <p className="lamina-label">{t('热图来源与数值定义')}</p>
          {summary.model?.training_data?.demo_only && (
            <StatRow label={t('训练样例')} value={t(summary.model.training_data.name || '—')} />
          )}
          <StatRow label={t('模型版本')} value={modelLabel(kind, result.model_identity, t)} />
          <StatRow label={t('阳性类别')} value={summary.positive_label || '—'} />
          <p className="mt-2 text-xs text-ink-500">{t(summary.value_contract?.source === 'patch_classifier_softmax_uint8'
            ? '本结果来自本机图块分类器，数值为目标类别softmax分数乘255后取整；不是TCGACancerMaps原始结果，也不是已校准的患癌概率。'
            : '此历史热图的上游数值定义未核准；保留原始数值，不将其解释为患癌概率。')}</p>
        </section>}

        {kind === 'tumor_heatmap' ? <IntensityDistribution kind="heatmap" summary={summary} selected={intensityRange} onSelect={onSelectIntensity} /> : <div className="space-y-2">
          <p className="lamina-label">{t('类别占比')}</p>
          {t(distribution.map((row) => {
            const key = statisticClassKey(row, resultLegend(result))
            const selected = visibleClasses.length === 1 && visibleClasses[0] === key
            return <button type="button" key={row.label} disabled={key === undefined} aria-pressed={selected}
              onClick={() => key !== undefined && onSelectClass(key)}
              className={`block w-full space-y-1 rounded-lg border p-2 text-left disabled:cursor-default ${selected ? 'border-pine-600 bg-pine-50' : 'border-transparent hover:border-pine-600'}`}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs text-ink">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: row.color }}
                    aria-hidden="true"
                  />
                  {t(row.label)}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-ink-500">
                  {t(formatPercentValue(row.percent))} · {t(formatInt(row.cells))}{summary.direct_inputs && t(' 像素')}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                <div
                  className="h-full rounded-full"
                  style={{ width: `${Math.min(100, row.percent)}%`, backgroundColor: row.color }}
                />
              </div>
            </button>
          }))}
        </div>}
        {kind !== 'tissue_semantic' && kind !== 'tumor_heatmap' && summary.note && (
          <p className="text-[11px] leading-relaxed text-ink-400">{t(summary.note)}</p>
        )}
      </div>
    )
  }

  if (kind === 'nuclei_segmentation') {
    const counts = (summary.counts || []) as Array<{
      key: string
      label: string
      color: string
      count: number
      percent: number
    }>
    const areas = (summary.nuclei_area_distribution || []) as Array<{key: string; label: string; color: string; area_px: number; area_um2: number | null; percent: number}>
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">{t("细胞核统计")}</p>
          <StatRow label={t("细胞核总数")} value={formatInt(summary.total_nuclei)} />
          <StatRow
            label={t("密度")}
            value={summary.density_per_mm2 ? `${formatInt(summary.density_per_mm2)} 个/mm²` : '缺少校准值'}
          />
          <StatRow label={t("分析区域")} value={summary.region_area_mm2 ? `${Number(summary.region_area_mm2).toFixed(3)} mm²` : '—'} />
          <details className="mt-2 text-xs text-ink-500"><summary className="cursor-pointer">{t('计算详情')}</summary>
            <StatRow label={t("模型")} value={typeof summary.model === 'object' ? summary.model?.name || '—' : String(summary.model || '—')} />
            <StatRow label={t('算法版本')} value={result.algorithm_version || '—'} />
          </details>
        </div>

        <div className="space-y-2">
          <p className="lamina-label">{t("分型计数")}</p>
          {t(counts.map((row) => (
            <button type="button" key={row.key} aria-pressed={visibleClasses.length === 1 && visibleClasses[0] === row.key}
              onClick={() => onSelectClass(row.key)} className={`block w-full space-y-1 rounded-lg border p-2 text-left ${visibleClasses.length === 1 && visibleClasses[0] === row.key ? 'border-pine-600 bg-pine-50' : 'border-transparent hover:border-pine-600'}`}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs text-ink">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: row.color }}
                    aria-hidden="true"
                  />
                  {t(row.label)}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-ink-500">
                  {t(formatInt(row.count))} · {t(formatPercentValue(row.percent))}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                <div
                  className="h-full rounded-full"
                  style={{ width: `${Math.min(100, row.percent)}%`, backgroundColor: row.color }}
                />
              </div>
            </button>
          )))}
        </div>
        <div className="space-y-2" aria-label={t('细胞核面积分布')}>
          <p className="lamina-label">{t('类别面积占比')}</p>
          <p className="text-[11px] leading-relaxed text-ink-500">{t('按质心选择实例并累计完整掩码面积；占比以有效实例总面积为分母，不是细胞数量或ROI组织面积。')}</p>
          {summary.nuclear_area_sampling?.available ? <>
            <StatRow label={t('细胞核总面积')} value={`${formatInt(summary.total_nuclear_area_px)} px²${summary.total_nuclear_area_um2 != null ? ` · ${Number(summary.total_nuclear_area_um2).toFixed(1)} µm²` : ''}`} />
            {areas.map(row => <button key={row.key} type="button" aria-label={`${t('面积')} · ${t(row.label)} · ${formatPercentValue(row.percent)}`}
              aria-pressed={visibleClasses.length === 1 && visibleClasses[0] === row.key} onClick={() => onSelectClass(row.key)}
              className={`block w-full space-y-1 rounded-lg border p-2 text-left ${visibleClasses.length === 1 && visibleClasses[0] === row.key ? 'border-pine-600 bg-pine-50' : 'border-transparent hover:border-pine-600'}`}>
              <span className="flex justify-between gap-2 text-xs"><span>{t(row.label)}</span><span className="font-mono">{formatPercentValue(row.percent)}</span></span>
              <span className="block text-[11px] font-mono text-ink-500">{formatInt(row.area_px)} px²{row.area_um2 != null ? ` · ${Number(row.area_um2).toFixed(1)} µm²` : ''}</span>
              <span className="block h-2 overflow-hidden rounded-full bg-sand-200"><span className="block h-full rounded-full" style={{width: `${Math.min(100, row.percent)}%`, backgroundColor: row.color}} /></span>
            </button>)}
          </> : <p className="text-xs text-ink-500">{t('该结果缺少有效实例面积，无法计算面积占比。')}</p>}
          {summary.nuclear_area_sampling?.excluded_instances > 0 ? <p className="text-xs text-coral-600">{t('缺少面积的实例未计入面积统计：')} {summary.nuclear_area_sampling.excluded_instances}</p> : null}
        </div>
        {t(summary.truncated ? (
          <p className="text-[11px] leading-relaxed text-coral-600">
            {t("实例数量超过上限，结果已按置信度截断。")}</p>
        ) : null)}
      </div>
    )
  }

  if (kind === 'similar_patches') {
    const matches = (summary.matches || []) as Array<{
      slide_id: string
      x: number
      y: number
      size: number
      similarity: number
    }>
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">{t("检索概览")}</p>
          <StatRow label={t("匹配数")} value={formatInt(matches.length)} />
          <StatRow label={t("索引图块")} value={formatInt(summary.index_patch_count)} />
          <StatRow label={t("模型")} value={String(summary.model || '—')} />
        </div>

        <div className="space-y-2">
          <p className="lamina-label">{t("匹配列表")}</p>
          {t(matches.map((match, index) => (
            <div key={`${match.x}-${match.y}-${index}`} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[11px] tabular-nums text-ink-500">
                  #{t(index + 1)} · ({t(match.x)}, {t(match.y)})
                </span>
                <span className="font-mono text-xs tabular-nums text-pine-700">
                  {t(match.similarity.toFixed(3))}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                <div
                  className="h-full rounded-full bg-teal"
                  style={{ width: `${Math.max(2, Math.min(100, match.similarity * 100))}%` }}
                />
              </div>
            </div>
          )))}
        </div>
        <p className="text-[11px] leading-relaxed text-ink-400">{t(summary.note)}</p>
      </div>
    )
  }

  return (
    <details className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
      <summary className="cursor-pointer text-xs text-ink-500">{t('技术详情')}</summary>
      <pre className="lamina-scroll max-h-64 overflow-auto font-mono text-[11px] leading-relaxed text-ink-500">
        {t(JSON.stringify(summary, null, 2))}
      </pre>
    </details>
  )
}

function RoiTab({
  roi,
  slide,
  results,
  onClearRoi,
  onFitRoi,
  mode,
  annotations,
  onSaveAnnotation,
  canDeleteAnnotation,
  onDeleteAnnotation,
  onSelectAnnotation,
  savingAnnotation,
}: {
  roi: RoiRect | null
  slide: ViewerSlide
  results: JobResult[]
  onClearRoi: () => void
  onFitRoi: () => void
  mode: ViewerMode
  annotations: AnnotationItem[]
  onSaveAnnotation?: (label: string) => void
  canDeleteAnnotation?: (annotation: AnnotationItem) => boolean
  onDeleteAnnotation: (id: string) => void
  onSelectAnnotation: (bounds: RoiRect) => void
  savingAnnotation: boolean
}) {
  useI18n()
  const [label, setLabel] = useState('')

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
        <p className="lamina-label">{t("当前 ROI")}</p>
        {t(roi ? (
          <>
            <StatRow label={t("左上角")} value={`(${Math.round(roi.x)}, ${Math.round(roi.y)})`} />
            <StatRow label={t("尺寸")} value={`${Math.round(roi.width)}×${Math.round(roi.height)} px`} />
            <StatRow label={t("面积")} value={formatAreaMm2(roi.width * roi.height, slide.mpp_x)} />
            {t(slide.mpp_x ? (
              <StatRow
                label={t("物理尺寸")}
                value={`${formatMicrons(roi.width * slide.mpp_x)} × ${formatMicrons(roi.height * slide.mpp_x)}`}
              />
            ) : null)}
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                onClick={onFitRoi}
                icon={<Maximize2 className="h-3.5 w-3.5" />}
                aria-label={t("缩放到 ROI")}
              >
                {t("缩放到 ROI")}</Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={onClearRoi}
                icon={<Eraser className="h-3.5 w-3.5" />}
                aria-label={t("清除 ROI")}
              >
                {t("清除")}</Button>
            </div>
          </>
        ) : (
          <p className="py-1 text-xs leading-relaxed text-ink-400">
            {t("在切片上框选区域，查看已保存结果的局部统计。")}</p>
        ))}
      </div>

      {t(mode === 'project' ? (
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          {onSaveAnnotation ? <>
          <p className="mb-2 text-xs font-medium text-ink">{t("保存为标注")}</p>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <Input
              aria-label={t("标注名称")}
              placeholder={t("标注名称（可选）")}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className="h-9 min-w-0 py-1 text-xs"
            />
            <Button
              size="sm"
              variant="primary"
              className="h-9 min-w-20 whitespace-nowrap enabled:shadow-sm disabled:!bg-sand-200 disabled:text-ink-400"
              disabled={!roi}
              loading={savingAnnotation}
              aria-busy={savingAnnotation}
              onClick={() => {
                onSaveAnnotation(label.trim())
                setLabel('')
              }}
              icon={<BookmarkPlus aria-hidden="true" className="h-4 w-4 shrink-0" />}
              aria-label={t("保存为标注")}
            >
              {t("保存")}</Button>
          </div>
          </> : <p className="lamina-label">{t("已有标注")}</p>}
          {t(annotations.length ? (
            <ul className="mt-2 space-y-1">
              {t(annotations.map((annotation) => (
                <li key={annotation.id} className="flex items-center gap-2 text-xs text-ink-500">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: annotation.color || '#F2A03D' }}
                    aria-hidden="true"
                  />
                  <span className="flex-1 truncate">{t(annotation.label || annotation.type)}</span>
                  <span className="font-mono text-[10px] text-ink-400">{t(annotation.type)}</span>
                  {annotation.type === 'rectangle' && <>
                    <button type="button" className="text-pine-700" onClick={() => {
                      const {min_x, min_y, max_x, max_y} = annotation.geometry
                      if (min_x != null && min_y != null && max_x != null && max_y != null)
                        onSelectAnnotation({x:min_x, y:min_y, width:max_x-min_x, height:max_y-min_y})
                    }}>{t('选用')}</button>
                    {canDeleteAnnotation?.(annotation) && <button type="button" className="text-coral-600" disabled={savingAnnotation}
                      onClick={() => onDeleteAnnotation(annotation.id)}>{t('删除标注')}</button>}
                  </>}
                </li>
              )))}
            </ul>
          ) : (
            <p className="mt-2 text-[11px] text-ink-400">{t("该切片暂无标注。")}</p>
          ))}
        </div>
      ) : null)}

      <div className="space-y-2">
        <p className="lamina-label">{t("各结果的分析范围")}</p>
        {t(results.length ? (
          results.map((item) => (
            <div key={item.job_id} className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium text-ink">{modelLabel(item.kind, item.model_identity, t)}</span>
                <span className="font-mono text-[10px] text-ink-400">
                  {t(item.overlay ? '叠加层' : '')}
                  {t(item.overlay && item.vector ? ' · ' : '')}
                  {t(item.vector ? '矢量' : '')}
                </span>
              </div>
              <p className="mt-1 font-mono text-[11px] leading-relaxed text-ink-500">{t(describeScope(item))}</p>
            </div>
          ))
        ) : (
          <p className="text-xs text-ink-400">{t("暂无结果。")}</p>
        ))}
      </div>
    </div>
  )
}

export default function RightPanel({
  scrollRef,
  source,
  statsLoading,
  statsError,
  onRetryStats,
  tab,
  onTabChange,
  mode,
  slide,
  model,
  results,
  result,
  overlay,
  visibleClasses,
  onToggleClass,
  onSelectClass,
  intensityRange,
  onSelectIntensity,
  onResetFilters,
  opacity,
  onOpacityChange,
  vector,
  vectorLoading,
  roi,
  onClearRoi,
  onFitRoi,
  interpretation,
  interpreting,
  interpretationError,
  onInterpret,
  kinds,
  history,
  onSelectResult,
  onCreateJob,
  creatingJob,
  pendingJob,
  annotations,
  onSaveAnnotation,
  canDeleteAnnotation,
  onDeleteAnnotation,
  onSelectAnnotation,
  savingAnnotation,
  onExportJob,
  exporting,
  onCollapse,
  onLocateEvidence,
}: RightPanelProps) {
  useI18n()
  const isProject = mode === 'project'
  const legend = resultLegend(result)
  const classesFiltered = legend.length > 0 && (visibleClasses.length !== legend.length || legend.some(item => !visibleClasses.includes(item.key)))
  const filterActive = classesFiltered || intensityRange !== null
  const items: TabItem[] = [
    { key: 'layers', label: '结果' },
    { key: 'roi', label: '选区' },
    ...(isProject ? [{ key: 'ai', label: '报告' }] : []),
    { key: 'analysis', label: isProject ? '历史与导出' : '结果历史' },
  ]

  const roiLabel = roi
    ? `ROI ${Math.round(roi.width)}×${Math.round(roi.height)} px`
    : '整张切片'

  return (
    <aside className="flex h-full w-full flex-col bg-sand-50">
      <div className="flex items-center justify-between gap-2 border-b border-sand-300/70 px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{t(analysisName(result?.kind || model?.kind || '', model?.title || '结果面板'))}</p>
        </div>
        {t(onCollapse ? (
          <button
            type="button"
            onClick={onCollapse}
            aria-label={t("收起面板")}
            className="hidden rounded-lg p-1 text-ink-400 hover:bg-sand-200 hover:text-ink lg:inline-flex"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        ) : null)}
      </div>

      {filterActive ? <div role="status" aria-label={t('当前图层筛选')} className="mx-3 my-2 rounded-lg border border-pine-600/30 bg-pine-50 p-2 text-xs">
        <div className="flex items-center justify-between gap-2"><span>{t('仅显示')} · {intensityRange ? `${intensityRange.low}–${intensityRange.high}` : visibleClasses.length === 1 ? t(legend.find(item => item.key === visibleClasses[0])?.label || visibleClasses[0]) : <>{visibleClasses.length}/{legend.length} {t('个类别')}</>}</span>
          <button type="button" className="shrink-0 underline" onClick={onResetFilters}>{t('显示全部结果')}</button></div>
        <p className="mt-1 text-[11px] text-ink-500">{t('筛选只改变图层显示，不改变统计分母。')}</p>
      </div> : null}

      <Tabs items={items} value={tab === 'stats' ? 'layers' : tab} onChange={(key) => onTabChange(key as PanelTab)} className="px-2 py-2 [&_button]:px-2 [&_button]:text-xs" />

      <div ref={scrollRef} className="lamina-scroll flex-1 overflow-y-auto px-3 pb-4">
        {t((tab === 'layers' || tab === 'stats') && result ? (
          <details className="mb-3 rounded-lg border border-sand-300 p-2 text-xs">
          <summary className="cursor-pointer font-medium text-ink-500">{t('图层显示设置')}</summary>
          <div className="pt-3">
          <LayersTab
            result={result}
            overlay={overlay}
            visibleClasses={visibleClasses}
            onToggleClass={onToggleClass}
            opacity={opacity}
            onOpacityChange={onOpacityChange}
            vector={vector}
            vectorLoading={vectorLoading}
            mode={mode}
          />
          </div>
          </details>
        ) : null)}

        {t(tab === 'layers' || tab === 'stats' ? <div className="space-y-3" aria-live="polite">
          <p className="text-xs font-medium">{t("统计范围：")}{t(roi ? '当前 ROI' : '整张切片')}</p>
          {t(statsLoading ? <Spinner label={t(roi ? '正在重算选区统计…' : '正在加载整片统计…')} /> : statsError ? <ErrorNotice error={statsError} onRetry={onRetryStats} /> : <>
            {t(result?.summary?.sampling ? <div className="rounded-lg border border-sand-300 p-2 text-xs">
              <StatRow label={t(result.kind === 'tumor_heatmap' ? '采样网格' : '采样像素')} value={formatInt(result.summary.sampled_pixels)} />
              {t(result.summary.annotated_pixels != null ? <StatRow label={t("已分类像素")} value={formatInt(result.summary.annotated_pixels)} /> : null)}
              {t(result.summary.unannotated_pixels != null ? <StatRow label={t("未分类像素（标签0）")} value={formatInt(result.summary.unannotated_pixels)} /> : null)}
              <p className="text-[11px] text-ink-400">{t(result.summary.sampling.resolution_note)}</p>
            </div> : null)}
            {t(taskNotices(result?.summary?.warnings || []).map((warning) => <p key={warning} className="text-xs text-coral-600">{t(warning)}</p>))}
            {!result && isAnalysisBusy(pendingJob)
              ? <p className="text-sm text-ink-500">{t('任务正在后台处理，完成后自动显示结果。')}</p>
              : <StatsTab result={result} visibleClasses={visibleClasses} onSelectClass={onSelectClass} intensityRange={intensityRange} onSelectIntensity={onSelectIntensity} />}
          </>)}
        </div> : null)}

        {t(tab === 'roi' ? (
          <RoiTab
            roi={roi}
            slide={slide}
            results={results}
            onClearRoi={onClearRoi}
            onFitRoi={onFitRoi}
            mode={mode}
            annotations={annotations}
            onSaveAnnotation={onSaveAnnotation}
            canDeleteAnnotation={canDeleteAnnotation}
            onDeleteAnnotation={onDeleteAnnotation}
            onSelectAnnotation={onSelectAnnotation}
            savingAnnotation={savingAnnotation}
          />
        ) : null)}

        {t(isProject && tab === 'ai' ? (
          source ? <ReportPanel key={source.slideId} source={source} roi={roi} results={results} onLocateEvidence={onLocateEvidence}
            quick={{ data: interpretation, loading: interpreting, error: interpretationError, scopeLabel: roiLabel, onInterpret }} /> : null
        ) : null)}

        {tab === 'analysis' ? <section aria-label={t('已保存结果历史')} className="space-y-3 pt-1">
          <p className="break-all text-sm font-semibold text-ink">{slideLabel(slide.name, slide.tags)}</p>
          {!history.length ? <p className="text-xs text-ink-500">{t('当前切片没有此模型的已保存结果。')}</p> : null}
          {history.map(({ item, version, created }) => {
            const current = item.job_id === result?.job_id
            const scope = item.summary?.scope
            return <div key={item.job_id} className={`rounded-xl border bg-white ${current ? 'border-pine-600' : 'border-sand-300'}`}>
              <button type="button" aria-pressed={current} disabled={current} onClick={() => onSelectResult(item.job_id)}
                className="block w-full rounded-xl p-3 text-left text-xs enabled:hover:bg-sand-100 disabled:cursor-default">
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">{modelLabel(item.kind, item.model_identity, t)}</span>
                  {current ? <span className="shrink-0 font-medium text-pine-700">{t('当前查看')}</span> : <ChevronRight className="h-4 w-4 shrink-0 text-ink-400" />}
                </span>
                <span className="mt-2 block text-ink-500">
                  {t('结果序号')} {version.replace(/^V/, '')} · {created || t('时间未知')} · {scope && scope.type !== 'whole_slide' ? t('局部 ROI') : item.summary?.overview ? t('整片概览（旧版）') : t('整张切片')}
                </span>
              </button>
              {isProject && source?.projectId && item.can_manage && <ResultStorage
                project={source.projectId} id={item.job_id} exporting={exporting}/>}
              {current && isProject ? <div className="px-3 pb-3">
                <ProjectPanel exportOnly result={result} kinds={kinds} defaultKind={item.kind}
                  roi={roi} slide={slide} creating={creatingJob} pendingJob={pendingJob} onCreateJob={onCreateJob}
                  onExportJob={onExportJob} exporting={exporting} canExport />
              </div> : null}
            </div>
          })}
        </section> : null}
      </div>
    </aside>
  )
}
