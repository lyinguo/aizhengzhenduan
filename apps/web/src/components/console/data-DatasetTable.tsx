/** 数据集列表：桌面端表格 + 窄屏卡片。 */
import { Eye, Pencil, Trash2 } from 'lucide-react'
import { Badge, Button } from '../ui'
import { formatDateTime } from './data-format'
import StateBadge from './data-StateBadge'
import { SPLITS, SPLIT_LABEL, TASK_TYPE_LABEL, type DatasetSummary } from './data-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


function SplitSummary({ split }: { split: Record<string, number> }) {
  useI18n()
  const entries = SPLITS.filter((name) => split?.[name] !== undefined)
  if (!entries.length) return <span className="text-ink-300">—</span>
  return (
    <div className="flex flex-wrap gap-1">
      {t(entries.map((name) => (
        <Badge key={name} tone="neutral">
          {t(SPLIT_LABEL[name])} <span className="font-mono tabular-nums">{t(split[name])}</span>
        </Badge>
      )))}
    </div>
  )
}

export default function DatasetTable({
  datasets,
  projectNames,
  canWrite,
  onSelect,
  onEdit,
  onDelete,
}: {
  datasets: DatasetSummary[]
  projectNames: Record<string, string>
  canWrite: (dataset: DatasetSummary) => boolean
  onSelect: (dataset: DatasetSummary) => void
  onEdit: (dataset: DatasetSummary) => void
  onDelete: (dataset: DatasetSummary) => void
}) {
  useI18n()
  return (
    <>
      <div className="hidden overflow-x-auto lg:block">
        <table className="w-full min-w-[920px] text-sm">
          <thead>
            <tr className="border-b border-sand-300/70 text-left text-xs uppercase tracking-wide text-ink-400">
              <th className="py-2 pr-3 font-medium">{t("数据集")}</th>
              <th className="px-3 py-2 font-medium">{t("任务")}</th>
              <th className="px-3 py-2 font-medium">{t("项目")}</th>
              <th className="px-3 py-2 font-medium">{t("样本")}</th>
              <th className="px-3 py-2 font-medium">{t("类别")}</th>
              <th className="px-3 py-2 font-medium">{t("划分")}</th>
              <th className="px-3 py-2 font-medium">{t("状态")}</th>
              <th className="px-3 py-2 font-medium">{t("创建时间")}</th>
              <th className="py-2 pl-3 text-right font-medium">{t("操作")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-sand-200">
            {t(datasets.map((dataset) => (
              <tr key={dataset.id} className="align-top hover:bg-sand-100/70">
                <td className="py-3 pr-3">
                  <button
                    type="button"
                    onClick={() => onSelect(dataset)}
                    className="text-left font-medium text-ink hover:text-pine-700"
                  >
                    {t(dataset.name)}
                  </button>
                  <p className="font-mono text-[11px] text-ink-300">{t(dataset.id)}</p>
                  {t(dataset.description ? (
                    <p className="mt-1 max-w-[260px] truncate text-xs text-ink-400">
                      {t(dataset.description)}
                    </p>
                  ) : null)}
                </td>
                <td className="px-3 py-3 text-ink-500">
                  {t(TASK_TYPE_LABEL[dataset.task_type] ?? dataset.task_type)}
                </td>
                <td className="px-3 py-3 text-ink-500">
                  {t(dataset.project_id ? projectNames[dataset.project_id] ?? '—' : '未归属')}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-ink">
                  {t(dataset.item_count)}
                </td>
                <td className="px-3 py-3">
                  {t(dataset.labels?.length ? (
                    <div className="flex max-w-[200px] flex-wrap gap-1">
                      {t(dataset.labels.slice(0, 4).map((label) => (
                        <Badge key={label} tone="pine">
                          {t(label)}
                        </Badge>
                      )))}
                      {t(dataset.labels.length > 4 ? (
                        <Badge tone="neutral">+{t(dataset.labels.length - 4)}</Badge>
                      ) : null)}
                    </div>
                  ) : (
                    <span className="text-ink-300">—</span>
                  ))}
                </td>
                <td className="px-3 py-3">
                  <SplitSummary split={dataset.split} />
                </td>
                <td className="px-3 py-3">
                  <StateBadge state={dataset.state} />
                </td>
                <td className="px-3 py-3 font-mono text-xs tabular-nums text-ink-400">
                  {t(formatDateTime(dataset.created_at))}
                </td>
                <td className="py-3 pl-3 text-right">
                  <div className="inline-flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Eye className="h-3.5 w-3.5" />}
                      onClick={() => onSelect(dataset)}
                    >
                      {t("详情")}</Button>
                    {t(canWrite(dataset) ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Pencil className="h-3.5 w-3.5" />}
                          onClick={() => onEdit(dataset)}
                        >
                          {t("编辑")}</Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-coral-600 hover:text-coral-600"
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                          onClick={() => onDelete(dataset)}
                        >
                          {t("删除")}</Button>
                      </>
                    ) : null)}
                  </div>
                </td>
              </tr>
            )))}
          </tbody>
        </table>
      </div>

      <div className="space-y-3 lg:hidden">
        {t(datasets.map((dataset) => (
          <div key={dataset.id} className="rounded-2xl border border-sand-300/70 bg-white/80 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => onSelect(dataset)}
                  className="truncate text-left text-sm font-medium text-ink hover:text-pine-700"
                >
                  {t(dataset.name)}
                </button>
                <p className="mt-1 text-xs text-ink-400">
                  {t(TASK_TYPE_LABEL[dataset.task_type] ?? dataset.task_type)} ·{t(' ')}
                  {t(dataset.project_id ? projectNames[dataset.project_id] ?? '—' : '未归属')}
                </p>
              </div>
              <StateBadge state={dataset.state} />
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-ink-500">
              <div>
                <dt className="text-ink-300">{t("样本数")}</dt>
                <dd className="font-mono tabular-nums">{t(dataset.item_count)}</dd>
              </div>
              <div>
                <dt className="text-ink-300">{t("创建时间")}</dt>
                <dd className="font-mono tabular-nums">{t(formatDateTime(dataset.created_at))}</dd>
              </div>
            </dl>
            <div className="mt-3">
              <SplitSummary split={dataset.split} />
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => onSelect(dataset)}>
                {t("详情")}</Button>
              {t(canWrite(dataset) ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => onEdit(dataset)}>
                    {t("编辑")}</Button>
                  <Button size="sm" variant="accent" onClick={() => onDelete(dataset)}>
                    {t("删除")}</Button>
                </>
              ) : null)}
            </div>
          </div>
        )))}
      </div>
    </>
  )
}
