/** 授权分析面板：项目切片及公开切片复用真实任务、进度与产物导出。 */
import { useEffect, useState } from 'react'
import { Play, Package } from 'lucide-react'
import { Button, Field, Select, Spinner } from '../components/ui'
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
  publicSlide?: boolean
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
  publicSlide = false,
}: ProjectPanelProps) {
  useI18n()
  const [kind, setKind] = useState(defaultKind)
  const [scope, setScope] = useState<'whole_slide' | 'rect'>(() => publicSlide || slide.width * slide.height > 4_000_000 ? 'rect' : 'whole_slide')
  const [device, setDevice] = useState<'cpu' | 'cuda'>('cpu')

  useEffect(() => {
    if (defaultKind) setKind(defaultKind)
  }, [defaultKind])

  const current = kinds.find((item) => item.kind === kind)
  const supportsRoi = current ? current.supports_roi : true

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
        {publicSlide ? <p className="text-xs leading-relaxed text-ink-500">{t('大切片请用B框选小区域。CPU推理需要时间；安装权重不会自动为每张切片计算所有结果。')}</p> : null}
        {current?.scope_note ? <p className="text-xs leading-relaxed text-coral-600">{t(current.scope_note)}</p> : null}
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

        {t(kind === 'nuclei_segmentation' ? (
          <p className="text-[11px] leading-relaxed text-coral-600">
            {t('细胞模型会校验原始区域和按像素尺度换算后的推理尺寸；范围过大时请缩小ROI。')}</p>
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
          disabled={!current || (scope === 'rect' && (!roi || !supportsRoi)) || pendingJob?.state === 'queued' || pendingJob?.state === 'running'}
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
