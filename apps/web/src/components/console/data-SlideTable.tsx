/** 切片列表：桌面端表格 + 窄屏卡片。 */
import { slideLabel } from '../../lib/clinicalPresentation'
import CachedThumbnail from '../CachedThumbnail'
import { useState } from 'react'
import { Archive, ExternalLink, FileImage } from 'lucide-react'
import { apiUrl, withToken } from '../../lib/api'
import { Badge, Button } from '../ui'
import { formatDateTime, formatPixels } from './data-format'
import StateBadge from './data-StateBadge'
import type { SlideItem } from './data-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


function Thumbnail({ projectId, slide }: { projectId: string; slide: SlideItem }) {
  useI18n()
  const [broken, setBroken] = useState(false)
  if (broken) {
    return (
      <div className="flex h-12 w-20 items-center justify-center rounded-lg border border-sand-300/70 bg-sand-200 text-ink-300">
        <FileImage className="h-4 w-4" />
      </div>
    )
  }
  return (
    <CachedThumbnail
      src={withToken(apiUrl(`/projects/${projectId}/slides/${slide.id}/thumbnail`))}
      alt={t(slideLabel(slide.name, slide.tags))}
      loading="lazy"
      onError={() => setBroken(true)}
      className="h-12 w-20 rounded-lg border border-sand-300/70 bg-sand-200 object-cover"
    />
  )
}

function Tags({ tags }: { tags: string[] }) {
  useI18n()
  if (!tags?.length) return <span className="text-ink-300">—</span>
  return (
    <div className="flex flex-wrap gap-1">
      {t(tags.map((tag) => (
        <Badge key={tag} tone="neutral">
          {t(tag)}
        </Badge>
      )))}
    </div>
  )
}

export default function SlideTable({
  projectId,
  slides,
  canArchive,
  canAnalyze,
  onOpen,
  onArchive,
}: {
  projectId: string
  slides: SlideItem[]
  canArchive: boolean
  canAnalyze: boolean
  onOpen: (slide: SlideItem) => void
  onArchive: (slide: SlideItem) => void
}) {
  useI18n()
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[880px] text-sm">
          <thead>
            <tr className="border-b border-sand-300/70 text-left text-xs uppercase tracking-wide text-ink-400">
              <th className="py-2 pr-3 font-medium">{t("缩略图")}</th>
              <th className="px-3 py-2 font-medium">{t("名称")}</th>
              <th className="px-3 py-2 font-medium">{t("尺寸")}</th>
              <th className="px-3 py-2 font-medium">MPP</th>
              <th className="px-3 py-2 font-medium">{t("状态")}</th>
              <th className="px-3 py-2 font-medium">{t("标签")}</th>
              <th className="px-3 py-2 font-medium">{t("创建时间")}</th>
              <th className="py-2 pl-3 text-right font-medium">{t("操作")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-sand-200">
            {t(slides.map((slide) => (
              <tr key={slide.id} className="align-middle hover:bg-sand-100/70">
                <td className="py-3 pr-3">
                  <Thumbnail projectId={projectId} slide={slide} />
                </td>
                <td className="px-3 py-3">
                  <p className="max-w-[240px] truncate font-medium text-ink" title={t(slideLabel(slide.name, slide.tags))}>
                    {t(slideLabel(slide.name, slide.tags))}
                  </p>
                  <p className="font-mono text-[11px] text-ink-300">{t(slide.id)}</p>
                  {t(slide.state === 'failed' && slide.error_message ? (
                    <p className="mt-1 max-w-[240px] text-xs text-coral-600">
                      {t(slide.error_message)}
                    </p>
                  ) : null)}
                </td>
                <td className="px-3 py-3 tabular-nums text-ink-500">
                  {t(formatPixels(slide.width, slide.height))}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-ink-500">
                  {t(slide.mpp_x ? slide.mpp_x.toFixed(4) : '—')}
                </td>
                <td className="px-3 py-3">
                  <StateBadge state={slide.state} />
                </td>
                <td className="px-3 py-3">
                  <Tags tags={slide.tags} />
                </td>
                <td className="px-3 py-3 font-mono text-xs tabular-nums text-ink-400">
                  {t(formatDateTime(slide.created_at))}
                </td>
                <td className="py-3 pl-3 text-right">
                  <div className="inline-flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<ExternalLink className="h-3.5 w-3.5" />}
                      onClick={() => onOpen(slide)}
                    >
                      {t(canAnalyze ? "阅片与分析" : "查看切片")}</Button>
                    {t(canArchive && slide.state !== 'archived' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-coral-600 hover:text-coral-600"
                        icon={<Archive className="h-3.5 w-3.5" />}
                        onClick={() => onArchive(slide)}
                      >
                        {t("归档")}</Button>
                    ) : null)}
                  </div>
                </td>
              </tr>
            )))}
          </tbody>
        </table>
      </div>

      <div className="space-y-3 md:hidden">
        {t(slides.map((slide) => (
          <div key={slide.id} className="rounded-2xl border border-sand-300/70 bg-white/80 p-4">
            <div className="flex gap-3">
              <Thumbnail projectId={projectId} slide={slide} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{t(slideLabel(slide.name, slide.tags))}</p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-400">
                  <StateBadge state={slide.state} />
                  <span className="tabular-nums">{t(formatPixels(slide.width, slide.height))}</span>
                </p>
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-ink-500">
              <div>
                <dt className="text-ink-300">MPP</dt>
                <dd className="font-mono tabular-nums">
                  {t(slide.mpp_x ? slide.mpp_x.toFixed(4) : '—')}
                </dd>
              </div>
              <div>
                <dt className="text-ink-300">{t("创建时间")}</dt>
                <dd className="font-mono tabular-nums">{t(formatDateTime(slide.created_at))}</dd>
              </div>
            </dl>
            <div className="mt-3">
              <Tags tags={slide.tags} />
            </div>
            {t(slide.state === 'failed' && slide.error_message ? (
              <p className="mt-2 text-xs text-coral-600">{t(slide.error_message)}</p>
            ) : null)}
            <div className="mt-3 flex justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                icon={<ExternalLink className="h-3.5 w-3.5" />}
                onClick={() => onOpen(slide)}
              >
                {t(canAnalyze ? "阅片与分析" : "查看切片")}</Button>
              {t(canArchive && slide.state !== 'archived' ? (
                <Button
                  size="sm"
                  variant="accent"
                  icon={<Archive className="h-3.5 w-3.5" />}
                  onClick={() => onArchive(slide)}
                >
                  {t("归档")}</Button>
              ) : null)}
            </div>
          </div>
        )))}
      </div>
    </>
  )
}
