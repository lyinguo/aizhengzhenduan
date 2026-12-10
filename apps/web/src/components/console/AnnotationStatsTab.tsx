/** 标注统计子页签：每个器官一条统计记录，编辑即新增或覆盖。 */
import { useId, useState, type FormEvent } from 'react'
import { Pencil } from 'lucide-react'
import { api } from '../../lib/api'
import { Button, Card, EmptyState, Field, Input, Modal, pushToast } from '../ui'
import { DataTable } from './DataTable'
import type { AnnotationStatRow, OrganRow } from './types'
import { errorMessage, formatCount } from './utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface StatRow {
  id: string
  organ: OrganRow
  stat: AnnotationStatRow | null
}

export function AnnotationStatsTab({
  organs,
  stats,
  onChanged,
}: {
  organs: OrganRow[]
  stats: AnnotationStatRow[]
  onChanged: () => void | Promise<void>
}) {
  useI18n()
  const formId = useId()
  const [editing, setEditing] = useState<OrganRow | null>(null)
  const [instances, setInstances] = useState('')
  const [categories, setCategories] = useState('')
  const [asOf, setAsOf] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const rows: StatRow[] = organs.map((organ) => ({
    id: organ.id,
    organ,
    stat: stats.find((item) => item.organ_id === organ.id) ?? null,
  }))

  const openEdit = (row: StatRow) => {
    setEditing(row.organ)
    setInstances(String(row.stat?.instances ?? 0))
    setCategories(String(row.stat?.categories ?? 0))
    setAsOf(row.stat?.as_of ?? '')
    setFormError(null)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!editing) return
    const instanceCount = Number(instances)
    const categoryCount = Number(categories)
    if (instances.trim() === '' || !Number.isFinite(instanceCount) || instanceCount < 0) {
      setFormError('标注实例需要是不小于 0 的数字')
      return
    }
    if (categories.trim() === '' || !Number.isFinite(categoryCount) || categoryCount < 0) {
      setFormError('类别数需要是不小于 0 的数字')
      return
    }
    if (asOf.trim().length > 32) {
      setFormError('统计口径不能超过 32 个字符')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      await api.put(`/admin/portal/annotation-stats/${editing.id}`, {
        instances: instanceCount,
        categories: categoryCount,
        as_of: asOf.trim() || null,
      })
      pushToast('已保存标注统计', 'success')
      setEditing(null)
      await onChanged()
    } catch (error) {
      setFormError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-ink">{t("标注统计")}</h2>
        <p className="mt-1 text-xs leading-relaxed text-ink-400">
          {t("按器官统计的标注实例与类别数，用于门户「有效标注实例」区域；保存即覆盖该器官的统计记录。")}</p>
      </div>

      <DataTable
        columns={[
          {
            key: 'organ',
            label: '器官',
            render: (row) => (
              <div>
                <p className="font-medium text-ink">{t(row.organ.name_zh)}</p>
                <p className="font-mono text-xs text-ink-400">{t(row.organ.code)}</p>
              </div>
            ),
          },
          {
            key: 'instances',
            label: '标注实例',
            className: 'w-32 text-right',
            render: (row) => <span className="tabular-nums text-ink">{t(formatCount(row.stat?.instances ?? 0))}</span>,
          },
          {
            key: 'categories',
            label: '类别数',
            className: 'w-24 text-right',
            render: (row) => <span className="tabular-nums text-ink">{t(formatCount(row.stat?.categories ?? 0))}</span>,
          },
          {
            key: 'as_of',
            label: '统计口径',
            className: 'w-32',
            render: (row) => <span className="font-mono text-xs text-ink-400">{t(row.stat?.as_of || '—')}</span>,
          },
        ]}
        rows={rows}
        getRowKey={(row) => row.id}
        empty={<EmptyState title={t("暂无器官")} description={t("请先在「器官与癌种」页签中创建器官。")} />}
        actions={(row) => (
          <Button
            variant="ghost"
            size="sm"
            icon={<Pencil className="h-3.5 w-3.5" />}
            onClick={() => openEdit(row)}
          >
            {t("编辑")}</Button>
        )}
      />

      <Modal
        open={Boolean(editing)}
        title={t(editing ? `标注统计：${editing.name_zh}` : '标注统计')}
        onClose={() => {
          if (!saving) setEditing(null)
        }}
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                if (!saving) setEditing(null)
              }}
              disabled={saving}
            >
              {t("取消")}</Button>
            <Button type="submit" form={formId} loading={saving}>
              {t("保存")}</Button>
          </>
        }
      >
        <form id={formId} onSubmit={handleSubmit} className="space-y-4">
          <Field label={t("标注实例")} required hint="不小于 0 的整数">
            <Input
              type="number"
              min={0}
              value={instances}
              disabled={saving}
              onChange={(event) => setInstances(event.target.value)}
            />
          </Field>
          <Field label={t("类别数")} required hint="不小于 0 的整数">
            <Input
              type="number"
              min={0}
              value={categories}
              disabled={saving}
              onChange={(event) => setCategories(event.target.value)}
            />
          </Field>
          <Field label={t("统计口径")} hint="如 2026-12，留空表示不标注">
            <Input
              value={asOf}
              maxLength={32}
              disabled={saving}
              placeholder="2026-12"
              onChange={(event) => setAsOf(event.target.value)}
            />
          </Field>
          {t(formError ? (
            <p
              role="alert"
              className="rounded-xl border border-coral-500/30 bg-coral-100/60 px-3 py-2 text-sm text-coral-600"
            >
              {t(formError)}
            </p>
          ) : null)}
        </form>
      </Modal>
    </Card>
  )
}
