/** 数据集列表：桌面端表格 + 窄屏卡片。 */
import { Eye, Pencil, Trash2 } from 'lucide-react'
import { Badge, Button } from '../ui'
import { formatDateTime } from './data-format'
import StateBadge from './data-StateBadge'
import { SPLITS, SPLIT_LABEL, TASK_TYPE_LABEL, type DatasetSummary } from './data-types'

function SplitSummary({ split }: { split: Record<string, number> }) {
  const entries = SPLITS.filter((name) => split?.[name] !== undefined)
  if (!entries.length) return <span className="text-ink-300">—</span>
  return (
    <div className="flex flex-wrap gap-1">
      {entries.map((name) => (
        <Badge key={name} tone="neutral">
          {SPLIT_LABEL[name]} <span className="font-mono tabular-nums">{split[name]}</span>
        </Badge>
      ))}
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
  return (
    <>
      <div className="hidden overflow-x-auto lg:block">
        <table className="w-full min-w-[920px] text-sm">
          <thead>
            <tr className="border-b border-sand-300/70 text-left text-xs uppercase tracking-wide text-ink-400">
              <th className="py-2 pr-3 font-medium">数据集</th>
              <th className="px-3 py-2 font-medium">任务</th>
              <th className="px-3 py-2 font-medium">项目</th>
              <th className="px-3 py-2 font-medium">样本</th>
              <th className="px-3 py-2 font-medium">类别</th>
              <th className="px-3 py-2 font-medium">划分</th>
              <th className="px-3 py-2 font-medium">状态</th>
              <th className="px-3 py-2 font-medium">创建时间</th>
              <th className="py-2 pl-3 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-sand-200">
            {datasets.map((dataset) => (
              <tr key={dataset.id} className="align-top hover:bg-sand-100/70">
                <td className="py-3 pr-3">
                  <button
                    type="button"
                    onClick={() => onSelect(dataset)}
                    className="text-left font-medium text-ink hover:text-pine-700"
                  >
                    {dataset.name}
                  </button>
                  <p className="font-mono text-[11px] text-ink-300">{dataset.id}</p>
                  {dataset.description ? (
                    <p className="mt-1 max-w-[260px] truncate text-xs text-ink-400">
                      {dataset.description}
                    </p>
                  ) : null}
                </td>
                <td className="px-3 py-3 text-ink-500">
                  {TASK_TYPE_LABEL[dataset.task_type] ?? dataset.task_type}
                </td>
                <td className="px-3 py-3 text-ink-500">
                  {dataset.project_id ? projectNames[dataset.project_id] ?? '—' : '未归属'}
                </td>
                <td className="px-3 py-3 font-mono tabular-nums text-ink">
                  {dataset.item_count}
                </td>
                <td className="px-3 py-3">
                  {dataset.labels?.length ? (
                    <div className="flex max-w-[200px] flex-wrap gap-1">
                      {dataset.labels.slice(0, 4).map((label) => (
                        <Badge key={label} tone="pine">
                          {label}
                        </Badge>
                      ))}
                      {dataset.labels.length > 4 ? (
                        <Badge tone="neutral">+{dataset.labels.length - 4}</Badge>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-ink-300">—</span>
                  )}
                </td>
                <td className="px-3 py-3">
                  <SplitSummary split={dataset.split} />
                </td>
                <td className="px-3 py-3">
                  <StateBadge state={dataset.state} />
                </td>
                <td className="px-3 py-3 font-mono text-xs tabular-nums text-ink-400">
                  {formatDateTime(dataset.created_at)}
                </td>
                <td className="py-3 pl-3 text-right">
                  <div className="inline-flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Eye className="h-3.5 w-3.5" />}
                      onClick={() => onSelect(dataset)}
                    >
                      详情
                    </Button>
                    {canWrite(dataset) ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Pencil className="h-3.5 w-3.5" />}
                          onClick={() => onEdit(dataset)}
                        >
                          编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-coral-600 hover:text-coral-600"
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                          onClick={() => onDelete(dataset)}
                        >
                          删除
                        </Button>
                      </>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="space-y-3 lg:hidden">
        {datasets.map((dataset) => (
          <div key={dataset.id} className="rounded-2xl border border-sand-300/70 bg-white/80 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => onSelect(dataset)}
                  className="truncate text-left text-sm font-medium text-ink hover:text-pine-700"
                >
                  {dataset.name}
                </button>
                <p className="mt-1 text-xs text-ink-400">
                  {TASK_TYPE_LABEL[dataset.task_type] ?? dataset.task_type} ·{' '}
                  {dataset.project_id ? projectNames[dataset.project_id] ?? '—' : '未归属'}
                </p>
              </div>
              <StateBadge state={dataset.state} />
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-ink-500">
              <div>
                <dt className="text-ink-300">样本数</dt>
                <dd className="font-mono tabular-nums">{dataset.item_count}</dd>
              </div>
              <div>
                <dt className="text-ink-300">创建时间</dt>
                <dd className="font-mono tabular-nums">{formatDateTime(dataset.created_at)}</dd>
              </div>
            </dl>
            <div className="mt-3">
              <SplitSummary split={dataset.split} />
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => onSelect(dataset)}>
                详情
              </Button>
              {canWrite(dataset) ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => onEdit(dataset)}>
                    编辑
                  </Button>
                  <Button size="sm" variant="accent" onClick={() => onDelete(dataset)}>
                    删除
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
