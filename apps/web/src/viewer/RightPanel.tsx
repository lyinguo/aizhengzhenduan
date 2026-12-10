/** 右侧面板：图层 / 分布统计 / ROI 区域 / AI 解读 / 分析（项目模式）。 */
import { useState } from 'react'
import { ChevronRight, Eraser, Maximize2, BookmarkPlus } from 'lucide-react'
import { Button, EmptyState, Input, Tabs, type TabItem } from '../components/ui'
import { MAX_NUCLEI } from './VectorLayer'
import InterpretationPanel from './InterpretationPanel'
import ProjectPanel from './ProjectPanel'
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
  type LegendItem,
  type OverlayManifest,
  type PanelTab,
  type RoiRect,
  type ShowcaseModel,
  type VectorPayload,
  type ViewerMode,
  type ViewerSlide,
} from './types'

interface RightPanelProps {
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
  opacity: number
  onOpacityChange: (value: number) => void
  vector: VectorPayload | null
  vectorLoading: boolean
  roi: RoiRect | null
  onClearRoi: () => void
  onFitRoi: () => void
  interpretation: Interpretation | null
  interpreting: boolean
  interpretationError: unknown
  onInterpret: () => void
  kinds: JobKindItem[]
  onCreateJob: (body: JobCreate) => void
  creatingJob: boolean
  pendingJob: JobBrief | null
  annotations: AnnotationItem[]
  onSaveAnnotation: (label: string) => void
  savingAnnotation: boolean
  onExportJob: () => void
  exporting: boolean
  onCollapse?: () => void
}

const KIND_LABEL: Record<string, string> = {
  tissue_mask: '组织前景估计',
  tissue_semantic: '组织语义分割',
  tumor_heatmap: '肿瘤分布热图',
  nuclei_segmentation: '细胞核分割与分型',
  similar_patches: '相似图块检索',
  patch_index: '图块嵌入索引',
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
  return (
    <div className="flex items-baseline justify-between gap-2 py-1">
      <span className="text-xs text-ink-500">{label}</span>
      <span className="font-mono text-xs tabular-nums text-ink">{value}</span>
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
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 hover:bg-sand-200/60">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
        aria-label={`显示类别 ${item.label}`}
        className="h-3.5 w-3.5 rounded border-sand-300 text-pine-600"
      />
      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: item.color }} aria-hidden="true" />
      <span className="flex-1 truncate text-xs text-ink">{item.label}</span>
      <span className="font-mono text-[10px] text-ink-400">{item.key}</span>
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
  hasAnalysisTab,
  onGoAnalysis,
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
  hasAnalysisTab: boolean
  onGoAnalysis: () => void
}) {
  if (!result) {
    return (
      <EmptyState
        title="当前模型暂无结果"
        description={
          mode === 'project'
            ? '可以在「分析」页签发起一次新的分析任务。'
            : '演示切片仅预计算了部分模型结果，请切换其他模型页签。'
        }
        action={
          hasAnalysisTab ? (
            <Button size="sm" variant="secondary" onClick={onGoAnalysis}>
              前往发起分析
            </Button>
          ) : undefined
        }
      />
    )
  }

  const isHeatmap = overlay?.type === 'heatmap'
  const nuclei = isNucleiVector(vector) ? vector : null
  const similar = isSimilarVector(vector) ? vector : null

  return (
    <div className="space-y-4">
      {overlay ? (
        <>
          <div>
            <p className="lamina-label">图例与类别</p>
            <div className="space-y-0.5">
              {overlay.legend.map((item) => (
                <LegendRow
                  key={item.key}
                  item={item}
                  checked={visibleClasses.includes(item.key)}
                  disabled={isHeatmap}
                  onToggle={() => onToggleClass(item.key)}
                />
              ))}
            </div>
            {isHeatmap ? (
              <p className="mt-1 text-[11px] leading-relaxed text-ink-400">
                热图为连续概率图，不按类别过滤；颜色由低到高表示阳性概率。
              </p>
            ) : null}
            {overlay.ramp?.length ? (
              <div className="mt-2">
                <div
                  className="h-2 w-full rounded-full"
                  style={{
                    background: `linear-gradient(90deg, ${overlay.ramp
                      .map(([position, color]) => `${color} ${Math.round((position / 255) * 100)}%`)
                      .join(', ')})`,
                  }}
                  aria-label="热图色带"
                />
                <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-400">
                  <span>0</span>
                  <span>概率</span>
                  <span>255</span>
                </div>
              </div>
            ) : null}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="overlay-opacity" className="lamina-label mb-0">
                透明度
              </label>
              <span className="font-mono text-xs tabular-nums text-ink">{opacity}%</span>
            </div>
            <input
              id="overlay-opacity"
              type="range"
              min={0}
              max={100}
              step={1}
              value={opacity}
              onChange={(event) => onOpacityChange(Number(event.target.value))}
              aria-label="叠加层透明度"
              className="mt-1 w-full accent-pine-600"
            />
          </div>

          <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
            <p className="lamina-label">叠加层信息</p>
            <StatRow label="类型" value={overlay.type} />
            <StatRow label="分析层 a" value={String(overlay.analysis_level ?? overlay.max_level)} />
            <StatRow label="下采样" value={overlay.downsample ? `${overlay.downsample}×` : '—'} />
            <StatRow label="网格尺寸" value={`${overlay.width}×${overlay.height}`} />
            <StatRow label="瓦片" value={`${overlay.tile_size}px`} />
            <StatRow label="设备" value={deviceLabel(result.device)} />
          </div>
        </>
      ) : null}

      {vectorLoading ? <p className="text-xs text-ink-400">矢量产物加载中…</p> : null}

      {nuclei ? (
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">细胞核实例</p>
          <StatRow label="实例数" value={formatInt(nuclei.instances.length)} />
          {nuclei.instances.length > MAX_NUCLEI ? (
            <p className="py-1 text-[11px] leading-relaxed text-coral-600">
              超过 {MAX_NUCLEI} 个，仅绘制前 {MAX_NUCLEI} 个。
            </p>
          ) : null}
          <div className="mt-1 space-y-0.5">
            {nuclei.types.map((type) => (
              <div key={type.key} className="flex items-center gap-2 py-0.5">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: type.color }} aria-hidden="true" />
                <span className="flex-1 text-xs text-ink">{type.label}</span>
                <span className="font-mono text-[11px] tabular-nums text-ink-400">
                  {formatInt(nuclei.instances.filter((instance) => instance.type === type.key).length)}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {similar ? (
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">相似图块</p>
          <StatRow label="匹配数" value={formatInt(similar.matches.length)} />
          <p className="pt-1 text-[11px] leading-relaxed text-ink-400">
            点击画布上的图块可平滑缩放到该位置；橙色虚线框为查询 ROI。
          </p>
        </div>
      ) : null}

      {!overlay && !nuclei && !similar && !vectorLoading ? (
        <p className="text-xs leading-relaxed text-ink-400">该结果没有叠加层或矢量产物。</p>
      ) : null}
    </div>
  )
}

function StatsTab({ result }: { result: JobResult | null }) {
  if (!result || !result.summary) {
    return <EmptyState title="暂无统计数据" description="当前模型没有已发布的结果摘要。" />
  }
  const summary = result.summary
  const kind = result.kind

  if (kind === 'tissue_mask') {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">组织前景</p>
          <StatRow label="覆盖率" value={formatPercent(summary.coverage)} />
          <StatRow label="组织像素" value={formatInt(summary.tissue_pixels)} />
          <StatRow label="有效像素" value={formatInt(summary.valid_pixels)} />
          <StatRow label="分析网格" value={`${summary.grid?.width}×${summary.grid?.height}`} />
          <StatRow label="下采样" value={summary.downsample ? `${summary.downsample}×` : '—'} />
          <StatRow label="耗时" value={summary.elapsed_seconds ? `${summary.elapsed_seconds}s` : '—'} />
        </div>
        <p className="text-[11px] leading-relaxed text-ink-400">{summary.note}</p>
      </div>
    )
  }

  if (kind === 'tissue_semantic' || kind === 'tumor_heatmap') {
    const distribution = (summary.distribution || []) as Array<{
      label: string
      cells: number
      percent: number
      color: string
    }>
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">{summary.result_name || '类别分布'}</p>
          <StatRow label="组织网格" value={formatInt(summary.tissue_cells)} />
          <StatRow label="有效网格" value={formatInt(summary.valid_cells)} />
          {kind === 'tumor_heatmap' ? (
            <StatRow
              label={`阳性占比（${summary.positive_label || 'tumor'}）`}
              value={formatPercent(summary.positive_fraction)}
            />
          ) : null}
        </div>

        <div className="space-y-2">
          <p className="lamina-label">类别占比</p>
          {distribution.map((row) => (
            <div key={row.label} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs text-ink">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: row.color }}
                    aria-hidden="true"
                  />
                  {row.label}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-ink-500">
                  {formatPercentValue(row.percent)} · {formatInt(row.cells)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                <div
                  className="h-full rounded-full"
                  style={{ width: `${Math.min(100, row.percent)}%`, backgroundColor: row.color }}
                />
              </div>
            </div>
          ))}
        </div>
        <p className="text-[11px] leading-relaxed text-ink-400">{summary.note}</p>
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
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">细胞核统计</p>
          <StatRow label="细胞核总数" value={formatInt(summary.total_nuclei)} />
          <StatRow
            label="密度"
            value={summary.density_per_mm2 ? `${formatInt(summary.density_per_mm2)} 个/mm²` : '缺少校准值'}
          />
          <StatRow label="分析区域" value={summary.region_area_mm2 ? `${summary.region_area_mm2} mm²` : '—'} />
          <StatRow label="模型" value={String(summary.model || '—')} />
        </div>

        <div className="space-y-2">
          <p className="lamina-label">分型计数</p>
          {counts.map((row) => (
            <div key={row.key} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs text-ink">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: row.color }}
                    aria-hidden="true"
                  />
                  {row.label}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-ink-500">
                  {formatInt(row.count)} · {formatPercentValue(row.percent)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                <div
                  className="h-full rounded-full"
                  style={{ width: `${Math.min(100, row.percent)}%`, backgroundColor: row.color }}
                />
              </div>
            </div>
          ))}
        </div>
        {summary.truncated ? (
          <p className="text-[11px] leading-relaxed text-coral-600">
            实例数量超过上限，结果已按置信度截断。
          </p>
        ) : null}
        <p className="text-[11px] leading-relaxed text-ink-400">{summary.note}</p>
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
          <p className="lamina-label">检索概览</p>
          <StatRow label="匹配数" value={formatInt(matches.length)} />
          <StatRow label="索引图块" value={formatInt(summary.index_patch_count)} />
          <StatRow label="模型" value={String(summary.model || '—')} />
        </div>

        <div className="space-y-2">
          <p className="lamina-label">匹配列表</p>
          {matches.map((match, index) => (
            <div key={`${match.x}-${match.y}-${index}`} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[11px] tabular-nums text-ink-500">
                  #{index + 1} · ({match.x}, {match.y})
                </span>
                <span className="font-mono text-xs tabular-nums text-pine-700">
                  {match.similarity.toFixed(3)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                <div
                  className="h-full rounded-full bg-teal"
                  style={{ width: `${Math.max(2, Math.min(100, match.similarity * 100))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
        <p className="text-[11px] leading-relaxed text-ink-400">{summary.note}</p>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
      <p className="lamina-label">结果摘要</p>
      <pre className="lamina-scroll max-h-64 overflow-auto font-mono text-[11px] leading-relaxed text-ink-500">
        {JSON.stringify(summary, null, 2)}
      </pre>
    </div>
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
  savingAnnotation,
}: {
  roi: RoiRect | null
  slide: ViewerSlide
  results: JobResult[]
  onClearRoi: () => void
  onFitRoi: () => void
  mode: ViewerMode
  annotations: AnnotationItem[]
  onSaveAnnotation: (label: string) => void
  savingAnnotation: boolean
}) {
  const [label, setLabel] = useState('')

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
        <p className="lamina-label">当前 ROI</p>
        {roi ? (
          <>
            <StatRow label="左上角" value={`(${Math.round(roi.x)}, ${Math.round(roi.y)})`} />
            <StatRow label="尺寸" value={`${Math.round(roi.width)}×${Math.round(roi.height)} px`} />
            <StatRow label="面积" value={formatAreaMm2(roi.width * roi.height, slide.mpp_x)} />
            {slide.mpp_x ? (
              <StatRow
                label="物理尺寸"
                value={`${formatMicrons(roi.width * slide.mpp_x)} × ${formatMicrons(roi.height * slide.mpp_x)}`}
              />
            ) : null}
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                onClick={onFitRoi}
                icon={<Maximize2 className="h-3.5 w-3.5" />}
                aria-label="缩放到 ROI"
              >
                缩放到 ROI
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={onClearRoi}
                icon={<Eraser className="h-3.5 w-3.5" />}
                aria-label="清除 ROI"
              >
                清除
              </Button>
            </div>
          </>
        ) : (
          <p className="py-1 text-xs leading-relaxed text-ink-400">
            使用工具条中的「框选 ROI」在画布上拖拽出矩形；ROI 会作为 AI 解读与新分析的范围。
          </p>
        )}
      </div>

      {mode === 'project' ? (
        <div className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
          <p className="lamina-label">保存为标注</p>
          <div className="flex gap-2">
            <Input
              aria-label="标注名称"
              placeholder="标注名称（可选）"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className="h-8 py-1 text-xs"
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={!roi}
              loading={savingAnnotation}
              onClick={() => {
                onSaveAnnotation(label.trim())
                setLabel('')
              }}
              icon={<BookmarkPlus className="h-3.5 w-3.5" />}
              aria-label="保存为标注"
            >
              保存
            </Button>
          </div>
          {annotations.length ? (
            <ul className="mt-2 space-y-1">
              {annotations.map((annotation) => (
                <li key={annotation.id} className="flex items-center gap-2 text-xs text-ink-500">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: annotation.color || '#F2A03D' }}
                    aria-hidden="true"
                  />
                  <span className="flex-1 truncate">{annotation.label || annotation.type}</span>
                  <span className="font-mono text-[10px] text-ink-400">{annotation.type}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[11px] text-ink-400">该切片暂无标注。</p>
          )}
        </div>
      ) : null}

      <div className="space-y-2">
        <p className="lamina-label">各结果的分析范围</p>
        {results.length ? (
          results.map((item) => (
            <div key={item.job_id} className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium text-ink">{KIND_LABEL[item.kind] || item.kind}</span>
                <span className="font-mono text-[10px] text-ink-400">
                  {item.overlay ? '叠加层' : ''}
                  {item.overlay && item.vector ? ' · ' : ''}
                  {item.vector ? '矢量' : ''}
                </span>
              </div>
              <p className="mt-1 font-mono text-[11px] leading-relaxed text-ink-500">{describeScope(item)}</p>
            </div>
          ))
        ) : (
          <p className="text-xs text-ink-400">暂无结果。</p>
        )}
      </div>
    </div>
  )
}

export default function RightPanel({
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
  onCreateJob,
  creatingJob,
  pendingJob,
  annotations,
  onSaveAnnotation,
  savingAnnotation,
  onExportJob,
  exporting,
  onCollapse,
}: RightPanelProps) {
  const isProject = mode === 'project'
  const items: TabItem[] = [
    { key: 'layers', label: '图层' },
    { key: 'stats', label: '分布统计' },
    { key: 'roi', label: 'ROI 区域' },
    { key: 'ai', label: 'AI 解读' },
    ...(isProject ? [{ key: 'analysis', label: '分析' }] : []),
  ]

  const roiLabel = roi
    ? `ROI ${Math.round(roi.width)}×${Math.round(roi.height)} px`
    : '整张切片'

  return (
    <aside className="flex h-full w-full flex-col bg-sand-50">
      <div className="flex items-center justify-between gap-2 border-b border-sand-300/70 px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{model?.title || '结果面板'}</p>
          <p className="truncate font-mono text-[11px] text-ink-400">
            {model?.subtitle || result?.kind || '—'}
          </p>
        </div>
        {onCollapse ? (
          <button
            type="button"
            onClick={onCollapse}
            aria-label="收起面板"
            className="hidden rounded-lg p-1 text-ink-400 hover:bg-sand-200 hover:text-ink lg:inline-flex"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      <Tabs items={items} value={tab} onChange={(key) => onTabChange(key as PanelTab)} className="px-2 py-2" />

      <div className="lamina-scroll flex-1 overflow-y-auto px-3 pb-4">
        {tab === 'layers' ? (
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
            hasAnalysisTab={isProject}
            onGoAnalysis={() => onTabChange('analysis')}
          />
        ) : null}

        {tab === 'stats' ? <StatsTab result={result} /> : null}

        {tab === 'roi' ? (
          <RoiTab
            roi={roi}
            slide={slide}
            results={results}
            onClearRoi={onClearRoi}
            onFitRoi={onFitRoi}
            mode={mode}
            annotations={annotations}
            onSaveAnnotation={onSaveAnnotation}
            savingAnnotation={savingAnnotation}
          />
        ) : null}

        {tab === 'ai' ? (
          <InterpretationPanel
            data={interpretation}
            loading={interpreting}
            error={interpretationError}
            scopeLabel={roiLabel}
            onInterpret={onInterpret}
          />
        ) : null}

        {tab === 'analysis' && isProject ? (
          <ProjectPanel
            kinds={kinds}
            defaultKind={model?.kind || ''}
            roi={roi}
            slide={slide}
            creating={creatingJob}
            pendingJob={pendingJob}
            onCreateJob={onCreateJob}
            onExportJob={onExportJob}
            exporting={exporting}
            canExport={Boolean(result?.export_url)}
          />
        ) : null}
      </div>
    </aside>
  )
}
