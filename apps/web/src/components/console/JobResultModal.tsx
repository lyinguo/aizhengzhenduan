/** 任务结果弹窗：关键指标 + 明细表 + 叠加层清单 + 矢量产物说明。 */
import { useCallback, useEffect, useState } from 'react'
import { Download, ExternalLink } from 'lucide-react'
import { api, apiUrl, withToken } from '../../lib/api'
import { Badge, Button, ErrorNotice, Modal, Spinner, pushToast } from '../ui'
import type { JobBrief, JobResultPayload, OverlayManifest } from './types'
import { downloadWithAuth, errorMessage, formatMetric } from './utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const SUMMARY_LABELS: Record<string, string> = {
  kind: '任务类型',
  result_name: '结果名称',
  algorithm_version: '算法版本',
  model: '模型',
  slide_id: '切片 ID',
  note: '说明',
  coverage: '覆盖率',
  coverage_percent: '覆盖率（%）',
  tissue_pixels: '组织像素',
  valid_pixels: '有效像素',
  total_nuclei: '细胞核总数',
  density_per_mm2: '密度（个/mm²）',
  region_area_mm2: '区域面积（mm²）',
  patch_count: '图块数量',
  dim: '特征维度',
  patch_size: '图块尺寸',
  stride: '步长',
  top_k: 'Top K',
  index_patch_count: '索引图块数',
  tissue_cells: '组织网格数',
  valid_cells: '有效网格数',
  positive_label: '阳性类别',
  positive_cells: '阳性网格数',
  positive_fraction: '阳性占比',
  elapsed_seconds: '耗时（秒）',
  truncated: '结果已截断',
  scale: '缩放',
  analysis_level: '分析层级',
  downsample: '降采样',
  patch_size_level0: '图块尺寸（level0）',
  label: '名称',
  cells: '网格数',
  count: '数量',
  percent: '占比（%）',
  fraction: '占比',
  color: '颜色',
  key: '标识',
  similarity: '相似度',
  x: 'X',
  y: 'Y',
  size: '尺寸',
  width: '宽',
  height: '高',
  type: '类型',
  geometry: '几何',
  device: '设备',
  scope: '分析范围',
  region: '区域',
  grid: '网格',
  query: '查询图块',
  labels: '类别',
  distribution: '类别分布',
  counts: '分型统计',
  matches: '相似图块',
  torch: 'torch',
  threads: '线程数',
}

const HIDDEN_SCALARS = new Set(['kind', 'result_name', 'algorithm_version', 'note', 'slide_id', 'device'])

function labelOf(key: string): string {
  return SUMMARY_LABELS[key] ?? key
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return formatMetric(value)
}

function ScalarGrid({ entries }: { entries: [string, unknown][] }) {
  useI18n()
  if (!entries.length) return <p className="text-xs text-ink-400">{t("该结果没有可展示的标量指标。")}</p>
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {t(entries.map(([key, value]) => (
        <div key={key} className="rounded-xl border border-sand-300/70 bg-white/70 px-3 py-2.5">
          <dt className="text-xs text-ink-400">{t(labelOf(key))}</dt>
          <dd className="mt-1 break-words text-sm font-medium tabular-nums text-ink">{t(cellText(value))}</dd>
        </div>
      )))}
    </dl>
  )
}

function ArrayBlock({ items }: { items: unknown[] }) {
  useI18n()
  if (!items.length) return <p className="text-xs text-ink-400">{t("空列表")}</p>
  if (items.every((item) => item === null || typeof item !== 'object')) {
    return (
      <div className="flex flex-wrap gap-1.5">
        {t(items.map((item, index) => (
          <Badge key={index} tone="neutral">
            {t(cellText(item))}
          </Badge>
        )))}
      </div>
    )
  }
  const columns = Array.from(
    new Set(items.flatMap((item) => Object.keys((item ?? {}) as Record<string, unknown>))),
  )
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-sand-300/70 text-ink-400">
            {t(columns.map((column) => (
              <th key={column} scope="col" className="px-2 py-1.5 font-medium">
                {t(labelOf(column))}
              </th>
            )))}
          </tr>
        </thead>
        <tbody className="divide-y divide-sand-200">
          {t(items.map((item, index) => (
            <tr key={index}>
              {t(columns.map((column) => {
                const value = (item ?? {}) as Record<string, unknown>
                const cell = value[column]
                if (column === 'color' && typeof cell === 'string') {
                  return (
                    <td key={column} className="px-2 py-1.5">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-3 w-3 rounded-full border border-sand-300"
                          style={{ backgroundColor: cell }}
                        />
                        <span className="font-mono text-ink-400">{t(cell)}</span>
                      </span>
                    </td>
                  )
                }
                return (
                  <td key={column} className="px-2 py-1.5 tabular-nums text-ink-500">
                    {t(cellText(cell))}
                  </td>
                )
              }))}
            </tr>
          )))}
        </tbody>
      </table>
    </div>
  )
}

function ObjectBlock({ value }: { value: Record<string, unknown> }) {
  useI18n()
  const entries = Object.entries(value)
  if (!entries.length) return <p className="text-xs text-ink-400">{t("空对象")}</p>
  return (
    <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
      {t(entries.map(([key, item]) => (
        <div key={key} className="flex items-baseline justify-between gap-3 border-b border-sand-200/70 py-1">
          <dt className="text-xs text-ink-400">{t(labelOf(key))}</dt>
          <dd className="break-all text-right font-mono text-xs text-ink-500">{t(cellText(item))}</dd>
        </div>
      )))}
    </dl>
  )
}

function OverlayBlock({ overlay }: { overlay: OverlayManifest | null }) {
  useI18n()
  return (
    <section className="rounded-xl border border-sand-300/70 bg-white/70 p-4">
      <h4 className="text-sm font-semibold text-ink">{t("叠加层清单")}</h4>
      {t(overlay ? (
        <div className="mt-3 space-y-3">
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {t([
              ['类型', overlay.type ?? '—'],
              ['尺寸', overlay.width && overlay.height ? `${overlay.width} × ${overlay.height}` : '—'],
              ['最大层级', overlay.max_level ?? '—'],
              ['瓦片尺寸', overlay.tile_size ?? '—'],
              ['默认不透明度', overlay.default_opacity ?? '—'],
              ['分析层级', overlay.analysis_level ?? '—'],
              ['降采样', overlay.downsample ?? '—'],
            ].map(([name, value]) => (
              <div key={String(name)}>
                <dt className="text-xs text-ink-400">{t(name)}</dt>
                <dd className="mt-0.5 text-sm tabular-nums text-ink">{t(String(value))}</dd>
              </div>
            )))}
          </dl>
          {t(overlay.legend?.length ? (
            <div className="flex flex-wrap gap-2">
              {t(overlay.legend.map((item, index) => (
                <span
                  key={`${item.key ?? index}`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-sand-300 px-2.5 py-1 text-xs text-ink-500"
                >
                  {t(item.color ? (
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                  ) : null)}
                  {t(item.label ?? item.key ?? '—')}
                </span>
              )))}
            </div>
          ) : null)}
          {t(overlay.tile_url_template ? (
            <p className="font-mono text-[11px] text-ink-400">{t("瓦片模板：")}{t(overlay.tile_url_template)}</p>
          ) : null)}
        </div>
      ) : (
        <p className="mt-2 text-xs text-ink-400">{t("该结果不包含叠加层。")}</p>
      ))}
    </section>
  )
}

export function JobResultModal({
  projectId,
  job,
  onClose,
}: {
  projectId: string
  job: JobBrief | null
  onClose: () => void
}) {
  useI18n()
  const [data, setData] = useState<JobResultPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    if (!job) {
      setData(null)
      setError(null)
      return
    }
    let active = true
    setLoading(true)
    setError(null)
    api
      .get<JobResultPayload>(`/projects/${projectId}/jobs/${job.id}/result`)
      .then((payload) => {
        if (active) setData(payload)
      })
      .catch((err) => {
        if (active) setError(err)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [projectId, job, reloadKey])

  const handleExport = useCallback(async () => {
    if (!job) return
    setExporting(true)
    try {
      await downloadWithAuth(`/projects/${projectId}/jobs/${job.id}/export`, `lamina-job-${job.id.slice(0, 8)}.zip`)
      pushToast('已开始下载结果包', 'success')
    } catch (err) {
      pushToast(errorMessage(err), 'error')
    } finally {
      setExporting(false)
    }
  }, [job, projectId])

  const summary = (data?.summary ?? {}) as Record<string, unknown>
  const scalars: [string, unknown][] = []
  const arrays: [string, unknown[]][] = []
  const objects: [string, Record<string, unknown>][] = []
  for (const [key, value] of Object.entries(summary)) {
    if (value === null || value === undefined) continue
    if (Array.isArray(value)) arrays.push([key, value])
    else if (typeof value === 'object') objects.push([key, value as Record<string, unknown>])
    else if (!HIDDEN_SCALARS.has(key)) scalars.push([key, value])
  }
  const note = typeof summary.note === 'string' ? summary.note : null

  return (
    <Modal
      open={Boolean(job)}
      title={t(job ? `任务结果：${job.kind_label ?? job.kind}` : '任务结果')}
      onClose={onClose}
      size="xl"
      footer={
        <>
          <Button
            variant="secondary"
            size="sm"
            icon={<Download className="h-4 w-4" />}
            loading={exporting}
            disabled={!data}
            onClick={() => void handleExport()}
          >
            {t("导出结果包")}</Button>
          <Button variant="primary" size="sm" onClick={onClose}>
            {t("关闭")}</Button>
        </>
      }
    >
      {t(loading ? (
        <Spinner label={t("正在加载任务结果")} />
      ) : error ? (
        <ErrorNotice error={error} onRetry={() => setReloadKey((value) => value + 1)} />
      ) : data ? (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="pine">{t(String(summary.result_name ?? data.kind))}</Badge>
            <span className="font-mono text-xs text-ink-400">
              {String(summary.algorithm_version ?? data.algorithm_version ?? '—')}
            </span>
            <span className="font-mono text-xs text-ink-400">{t("设备")}{data.device?.backend==='rocm'?'AMD ROCm · '+(data.device.worker||'GPU'):t(data.device?.type ?? '—')}</span>
            <span className="font-mono text-xs text-ink-400">{t("坐标空间")}{t(data.coordinate_space)}</span>
          </div>

          {t(note ? <p className="rounded-xl bg-sand-200/60 px-3 py-2 text-xs leading-relaxed text-ink-500">{t(note)}</p> : null)}

          <section className="space-y-2">
            <h4 className="text-sm font-semibold text-ink">{t("关键指标")}</h4>
            <ScalarGrid entries={scalars} />
          </section>

          {t(arrays.map(([key, items]) => (
            <section key={key} className="space-y-2">
              <h4 className="text-sm font-semibold text-ink">{t(labelOf(key))}</h4>
              <ArrayBlock items={items} />
            </section>
          )))}

          {t(objects.map(([key, value]) => (
            <section key={key} className="space-y-2">
              <h4 className="text-sm font-semibold text-ink">{t(labelOf(key))}</h4>
              <ObjectBlock value={value} />
            </section>
          )))}

          <OverlayBlock overlay={data.overlay} />

          <section className="rounded-xl border border-sand-300/70 bg-white/70 p-4">
            <h4 className="text-sm font-semibold text-ink">{t("矢量产物")}</h4>
            {t(data.vector ? (
              <div className="mt-2 space-y-2">
                <p className="text-xs text-ink-500">
                  {t("文件")}<span className="font-mono text-ink">{t(data.vector)}</span> {t("· 坐标空间")}{t(' ')}
                  <span className="font-mono text-ink">{t(data.coordinate_space)}</span>
                </p>
                <a
                  href={withToken(apiUrl(`/projects/${projectId}/jobs/${data.job_id}/vector`))}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-pine-700 underline hover:text-pine-600"
                >
                  {t("查看矢量 JSON")}<ExternalLink className="h-3 w-3" />
                </a>
              </div>
            ) : (
              <p className="mt-2 text-xs text-ink-400">{t("该结果不包含矢量产物。")}</p>
            ))}
          </section>
        </div>
      ) : (
        <p className="text-sm text-ink-400">{t("未选择任务。")}</p>
      ))}
    </Modal>
  )
}
