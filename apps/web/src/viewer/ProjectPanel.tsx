/** 项目模式专属：发起新分析、任务进度与产物导出。 */
import { useEffect, useState } from 'react'
import { Play, Package } from 'lucide-react'
import { Button, Field, Select, Spinner } from '../components/ui'
import { formatInt } from './format'
import type { JobBrief, JobCreate, JobKindItem, RoiRect, ViewerSlide } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface ProjectPanelProps {
  kinds: JobKindItem[]
  defaultKind: string
  roi: RoiRect | null
  slide: ViewerSlide
  creating: boolean
  pendingJob: JobBrief | null
  onCreateJob: (body: JobCreate) => void
  onExportJob: () => void
  exporting: boolean
  canExport: boolean
}

const STATE_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  cancel_requested: '取消中',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
}

export default function ProjectPanel({
  kinds,
  defaultKind,
  roi,
  slide,
  creating,
  pendingJob,
  onCreateJob,
  onExportJob,
  exporting,
  canExport,
}: ProjectPanelProps) {
  useI18n()
  const [kind, setKind] = useState(defaultKind)
  const [scope, setScope] = useState<'whole_slide' | 'rect'>('whole_slide')
  const [device, setDevice] = useState<'cpu' | 'cuda'>('cpu')

  useEffect(() => {
    if (defaultKind) setKind(defaultKind)
  }, [defaultKind])

  const current = kinds.find((item) => item.kind === kind)
  const supportsRoi = current ? current.supports_roi : true
  const roiPixels = roi ? roi.width * roi.height : 0
  const nucleiTooLarge = kind === 'nuclei_segmentation' && scope === 'rect' && roiPixels > 4_000_000
  const nucleiWholeSlide = kind === 'nuclei_segmentation' && scope === 'whole_slide'

  const submit = () => {
    if (scope === 'rect' && roi) {
      onCreateJob({
        kind,
        device,
        scope: {
          type: 'rect',
          geometry: {
            min_x: Math.max(0, Math.floor(roi.x)),
            min_y: Math.max(0, Math.floor(roi.y)),
            max_x: Math.min(slide.width, Math.ceil(roi.x + roi.width)),
            max_y: Math.min(slide.height, Math.ceil(roi.y + roi.height)),
          },
        },
      })
      return
    }
    onCreateJob({ kind, device, scope: { type: 'whole_slide' } })
  }

  const progress =
    pendingJob && pendingJob.total_units
      ? Math.min(100, Math.round(((pendingJob.done_units || 0) / pendingJob.total_units) * 100))
      : null

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border border-sand-300/70 bg-sand-100/70 p-3">
        <Field label={t("分析类型")}>
          <Select aria-label={t("分析类型")} value={kind} onChange={(event) => setKind(event.target.value)}>
            {t(kinds.map((item) => (
              <option key={item.kind} value={item.kind}>
                {t(item.label)}
              </option>
            )))}
          </Select>
        </Field>

        <Field label={t("分析范围")}>
          <Select
            aria-label={t("分析范围")}
            value={scope}
            onChange={(event) => setScope(event.target.value as 'whole_slide' | 'rect')}
          >
            <option value="whole_slide">{t("整张切片")}</option>
            <option value="rect" disabled={!roi || !supportsRoi}>
              {t(roi ? '当前 ROI' : '当前 ROI（请先框选）')}
            </option>
          </Select>
        </Field>

        <Field label={t("设备")}>
          <Select
            aria-label={t("设备")}
            value={device}
            onChange={(event) => setDevice(event.target.value as 'cpu' | 'cuda')}
          >
            <option value="cpu">CPU</option>
            <option value="cuda">CUDA</option>
          </Select>
        </Field>

        {t(nucleiWholeSlide ? (
          <p className="text-[11px] leading-relaxed text-coral-600">
            {t("细胞核分割对区域大小敏感（上限 400 万像素），建议先框选 ROI 再发起。")}</p>
        ) : null)}
        {t(nucleiTooLarge ? (
          <p className="text-[11px] leading-relaxed text-coral-600">
            {t("当前 ROI 约")}{t(formatInt(roiPixels))} {t("像素，超过细胞核分割上限 4,000,000 像素。")}</p>
        ) : null)}
        {t(current?.needs_classifier ? (
          <p className="text-[11px] leading-relaxed text-ink-400">{t("该类型需要已部署的分类模型。")}</p>
        ) : null)}

        <Button
          size="sm"
          variant="primary"
          className="w-full"
          onClick={submit}
          loading={creating}
          disabled={!kinds.length || (scope === 'rect' && !roi) || nucleiTooLarge}
          icon={<Play className="h-3.5 w-3.5" />}
          aria-label={t("发起分析")}
        >
          {t("发起分析")}</Button>
        <p className="font-mono text-[11px] text-ink-400">
          {t(`切片 ${slide.width}×${slide.height} px`)}
        </p>
      </div>

      {t(pendingJob ? (
        <div className="rounded-xl border border-sand-300/70 bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink">{t(pendingJob.kind_label || pendingJob.kind)}</span>
            <span className="font-mono text-[11px] text-ink-400">
              {t(STATE_LABEL[pendingJob.state] || pendingJob.state)}
            </span>
          </div>
          {t(progress !== null ? (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-sand-200">
              <div className="h-full rounded-full bg-pine-600 transition-all" style={{ width: `${progress}%` }} />
            </div>
          ) : null)}
          {t(pendingJob.state === 'queued' || pendingJob.state === 'running' ? (
            <div className="mt-2">
              <Spinner label={t("每 2 秒轮询任务状态…")} />
            </div>
          ) : null)}
          {t(pendingJob.error_message ? (
            <p className="mt-2 text-[11px] leading-relaxed text-coral-600">{t(pendingJob.error_message)}</p>
          ) : null)}
        </div>
      ) : null)}

      <div className="space-y-2">
        <p className="lamina-label">{t("产物导出")}</p>
        <Button
          size="sm"
          variant="secondary"
          className="w-full"
          onClick={onExportJob}
          loading={exporting}
          disabled={!canExport}
          icon={<Package className="h-3.5 w-3.5" />}
          aria-label={t("导出任务产物")}
        >
          {t("导出当前结果产物（ZIP）")}</Button>
        <p className="text-[11px] leading-relaxed text-ink-400">
          {t("压缩包包含任务摘要、指标 CSV、清单与矢量产物，不含原始切片图像。")}</p>
      </div>
    </div>
  )
}
