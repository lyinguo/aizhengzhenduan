/**
 * 门户内容通用 CRUD 区块：列表 + 新建/编辑弹窗 + 删除确认 + 排序 + 可见性开关。
 * 由字段配置驱动，接口约定：POST 创建、PATCH /{id} 更新、DELETE /{id} 删除。
 */
import { useId, useMemo, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react'
import { api } from '../../lib/api'
import { Button, Card, EmptyState, Field, Input, Modal, Select, Textarea, pushToast } from '../ui'
import { ConfirmDialog, DataTable, Switch, type DataColumn } from './DataTable'
import { errorMessage } from './utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


export type CrudFieldType = 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'json'

export interface SelectOption {
  value: string
  label: string
}

export interface CrudField {
  name: string
  label: string
  type: CrudFieldType
  required?: boolean
  maxLength?: number
  min?: number
  hint?: string
  placeholder?: string
  /** 创建后不可修改的字段（如唯一标识、外键） */
  createOnly?: boolean
  options?: SelectOption[]
  /** 新建时的初始值 */
  defaultValue?: unknown
}

export interface CrudRow {
  id: string
  order_index?: number
  visible?: boolean
}

type FormValues = Record<string, string | boolean>

export interface CrudSectionProps<T extends CrudRow> {
  title: string
  description?: string
  endpoint: string
  rows: T[]
  columns: DataColumn<T>[]
  fields: CrudField[]
  hasVisible?: boolean
  visibilityLabel?: string
  rowLabel: (row: T) => string
  onChanged: () => void | Promise<void>
}

function initialValues<T extends CrudRow>(fields: CrudField[], row: T | null, nextOrder: number): FormValues {
  const values: FormValues = {}
  for (const field of fields) {
    const raw = row ? (row as Record<string, unknown>)[field.name] : undefined
    const fallback = row ? undefined : field.defaultValue
    if (field.type === 'boolean') {
      values[field.name] = row ? Boolean(raw) : Boolean(fallback ?? field.name === 'visible')
    } else if (field.type === 'json') {
      values[field.name] = JSON.stringify(raw ?? fallback ?? {}, null, 2)
    } else if (field.type === 'number') {
      if (raw !== null && raw !== undefined) values[field.name] = String(raw)
      else if (fallback !== undefined) values[field.name] = String(fallback)
      else values[field.name] = field.name === 'order_index' ? String(nextOrder) : ''
    } else {
      values[field.name] = raw === null || raw === undefined ? String(fallback ?? '') : String(raw)
    }
  }
  return values
}

function buildPayload(
  fields: CrudField[],
  values: FormValues,
  editing: boolean,
): { payload?: Record<string, unknown>; error?: string } {
  const payload: Record<string, unknown> = {}
  for (const field of fields) {
    if (editing && field.createOnly) continue
    const raw = values[field.name]
    if (field.type === 'boolean') {
      payload[field.name] = Boolean(raw)
      continue
    }
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (field.type === 'number') {
      if (!text) {
        if (field.required) return { error: `请填写${field.label}` }
        continue
      }
      const numeric = Number(text)
      if (!Number.isFinite(numeric)) return { error: `${field.label}需要是数字` }
      if (field.min !== undefined && numeric < field.min) return { error: `${field.label}不能小于 ${field.min}` }
      payload[field.name] = numeric
      continue
    }
    if (field.type === 'json') {
      if (!text) {
        if (field.required) return { error: `请填写${field.label}` }
        continue
      }
      try {
        payload[field.name] = JSON.parse(text)
      } catch {
        return { error: `${field.label}需要是可解析的 JSON` }
      }
      continue
    }
    if (!text) {
      if (field.required) return { error: `请填写${field.label}` }
      payload[field.name] = null
      continue
    }
    if (field.maxLength && text.length > field.maxLength) {
      return { error: `${field.label}不能超过 ${field.maxLength} 个字符` }
    }
    payload[field.name] = text
  }
  return { payload }
}

export function CrudSection<T extends CrudRow>({
  title,
  description,
  endpoint,
  rows,
  columns,
  fields,
  hasVisible = false,
  visibilityLabel,
  rowLabel,
  onChanged,
}: CrudSectionProps<T>) {
  useI18n()
  const formId = useId()
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<T | null>(null)
  const [values, setValues] = useState<FormValues>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<T | null>(null)
  const [deletingBusy, setDeletingBusy] = useState(false)
  const [busy, setBusy] = useState(false)

  const nextOrder = useMemo(
    () => (rows.length ? Math.max(...rows.map((row) => row.order_index ?? 0)) + 1 : 0),
    [rows],
  )

  const openCreate = () => {
    setEditing(null)
    setValues(initialValues(fields, null, nextOrder))
    setFormError(null)
    setModalOpen(true)
  }

  const openEdit = (row: T) => {
    setEditing(row)
    setValues(initialValues(fields, row, nextOrder))
    setFormError(null)
    setModalOpen(true)
  }

  const closeModal = () => {
    if (saving) return
    setModalOpen(false)
  }

  const patchRow = async (row: T, body: Record<string, unknown>, okText: string) => {
    setBusy(true)
    try {
      await api.patch(`${endpoint}/${row.id}`, body)
      pushToast(okText, 'success')
      await onChanged()
    } catch (error) {
      pushToast(errorMessage(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  const move = async (index: number, direction: -1 | 1) => {
    const row = rows[index]
    const other = rows[index + direction]
    if (!row || !other) return
    const current = row.order_index ?? index
    const target = other.order_index ?? index + direction
    const nextOther = current === target ? target + direction : current
    setBusy(true)
    try {
      await api.patch(`${endpoint}/${row.id}`, { order_index: target })
      await api.patch(`${endpoint}/${other.id}`, { order_index: nextOther })
      pushToast('已调整排序', 'success')
      await onChanged()
    } catch (error) {
      pushToast(errorMessage(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const { payload, error } = buildPayload(fields, values, Boolean(editing))
    if (!payload) {
      setFormError(error ?? '表单校验未通过')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      if (editing) {
        await api.patch(`${endpoint}/${editing.id}`, payload)
        pushToast(`已更新${title}`, 'success')
      } else {
        await api.post(endpoint, payload)
        pushToast(`已创建${title}`, 'success')
      }
      setModalOpen(false)
      await onChanged()
    } catch (error) {
      setFormError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!deleting) return
    setDeletingBusy(true)
    try {
      await api.del(`${endpoint}/${deleting.id}`)
      pushToast(`已删除${title}`, 'success')
      setDeleting(null)
      await onChanged()
    } catch (error) {
      pushToast(errorMessage(error), 'error')
    } finally {
      setDeletingBusy(false)
    }
  }

  const allColumns = useMemo<DataColumn<T>[]>(() => {
    const orderColumn: DataColumn<T> = {
      key: '__order',
      label: '排序',
      className: 'w-36',
      render: (row) => {
        const index = rows.indexOf(row)
        return (
          <div className="flex items-center justify-end gap-1">
            <input
              key={`${row.id}-${row.order_index}`}
              type="number"
              defaultValue={row.order_index ?? 0}
              disabled={busy}
              aria-label={t("排序值")}
              onBlur={(event) => {
                const next = Number(event.target.value)
                if (event.target.value.trim() === '' || !Number.isFinite(next)) return
                if (next !== (row.order_index ?? 0)) void patchRow(row, { order_index: next }, '已更新排序')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
              }}
              className="lamina-input h-8 w-16 px-2 py-1 text-right tabular-nums"
            />
            <button
              type="button"
              aria-label={t("上移")}
              disabled={busy || index <= 0}
              onClick={() => void move(index, -1)}
              className="rounded-lg p-1 text-ink-400 hover:bg-sand-200 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label={t("下移")}
              disabled={busy || index < 0 || index >= rows.length - 1}
              onClick={() => void move(index, 1)}
              className="rounded-lg p-1 text-ink-400 hover:bg-sand-200 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          </div>
        )
      },
    }
    const visibleColumn: DataColumn<T> = {
      key: '__visible',
      label: visibilityLabel || '可见',
      className: visibilityLabel ? 'w-32' : 'w-20',
      render: (row) => (
        <div className="flex justify-end md:justify-start">
          <Switch
            checked={Boolean(row.visible)}
            disabled={busy}
            label={visibilityLabel ? rowLabel(row) + ' · ' + t(visibilityLabel) : t(`${rowLabel(row)} 是否在门户显示`)}
            onChange={(next) => void patchRow(row, { visible: next }, visibilityLabel ? '已保存' : next ? '已设为可见' : '已隐藏')}
          />
        </div>
      ),
    }
    return hasVisible ? [...columns, orderColumn, visibleColumn] : [...columns, orderColumn]
  }, [busy, columns, hasVisible, rowLabel, rows, visibilityLabel])

  const renderField = (field: CrudField) => {
    const value = values[field.name]
    const locked = Boolean(editing) && Boolean(field.createOnly)
    const disabled = saving || locked
    const setValue = (next: string | boolean) => setValues((prev) => ({ ...prev, [field.name]: next }))

    if (field.type === 'boolean') {
      return (
        <label key={field.name} className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={Boolean(value)}
            disabled={disabled}
            onChange={(event) => setValue(event.target.checked)}
            className="h-4 w-4 rounded border-sand-300 text-pine-600 focus:ring-pine-500"
          />
          <span>{t(field.label)}</span>
        </label>
      )
    }

    if (field.type === 'select') {
      const options = field.options ?? []
      const current = typeof value === 'string' ? value : ''
      const known = current === '' || options.some((option) => option.value === current)
      return (
        <Field
          key={field.name}
          label={t(field.label)}
          required={field.required}
          hint={locked ? '创建后不可修改' : field.hint}
        >
          <Select value={current} disabled={disabled} onChange={(event) => setValue(event.target.value)}>
            {t(field.required ? null : <option value="">{t("（不设置）")}</option>)}
            {t(!known ? <option value={current}>{t(current)}</option> : null)}
            {t(options.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            )))}
          </Select>
        </Field>
      )
    }

    if (field.type === 'textarea') {
      return (
        <Field key={field.name} label={t(field.label)} required={field.required} hint={field.hint}>
          <Textarea
            value={typeof value === 'string' ? value : ''}
            disabled={disabled}
            placeholder={t(field.placeholder)}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
      )
    }

    if (field.type === 'json') {
      const text = typeof value === 'string' ? value : ''
      let parseError: string | null = null
      try {
        JSON.parse(text)
      } catch {
        parseError = 'JSON 无法解析，请检查括号与引号'
      }
      return (
        <Field key={field.name} label={t(field.label)} required={field.required} hint={field.hint}>
          <Textarea
            value={text}
            disabled={disabled}
            spellCheck={false}
            onChange={(event) => setValue(event.target.value)}
            className="font-mono text-xs leading-relaxed"
          />
          <span className={`mt-1 block text-xs ${parseError ? 'text-coral-600' : 'text-ink-300'}`}>
            {t(parseError ?? 'JSON 可解析')}
          </span>
        </Field>
      )
    }

    return (
      <Field
        key={field.name}
        label={t(field.label)}
        required={field.required}
        hint={locked ? '创建后不可修改' : field.hint}
      >
        <Input
          type={field.type === 'number' ? 'number' : 'text'}
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          maxLength={field.maxLength}
          min={field.min}
          placeholder={t(field.placeholder)}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
    )
  }

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{t(title)}</h2>
          {t(description ? <p className="mt-1 text-xs leading-relaxed text-ink-400">{t(description)}</p> : null)}
        </div>
        <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={openCreate}>
          {t("新建")}</Button>
      </div>

      <DataTable
        columns={allColumns}
        rows={rows}
        getRowKey={(row) => row.id}
        empty={
          <EmptyState
            title={t(`暂无${title}`)}
            description={t("点击右上角「新建」添加第一条内容。")}
            action={
              <Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={openCreate}>
                {t("新建")}</Button>
            }
          />
        }
        actions={(row) => (
          <div className="flex items-center justify-end gap-1">
            <Button
              variant="ghost"
              size="sm"
              icon={<Pencil className="h-3.5 w-3.5" />}
              onClick={() => openEdit(row)}
            >
              {t("编辑")}</Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-coral-600 hover:bg-coral-100"
              icon={<Trash2 className="h-3.5 w-3.5" />}
              onClick={() => setDeleting(row)}
            >
              {t("删除")}</Button>
          </div>
        )}
      />

      <Modal
        open={modalOpen}
        title={t(editing ? `编辑${title}` : `新建${title}`)}
        onClose={closeModal}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={closeModal} disabled={saving}>
              {t("取消")}</Button>
            <Button type="submit" form={formId} loading={saving}>
              {t(editing ? '保存修改' : '创建')}
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={handleSubmit} className="space-y-4">
          {t(fields.map(renderField))}
          {t(formError ? (
            <p role="alert" className="rounded-xl border border-coral-500/30 bg-coral-100/60 px-3 py-2 text-sm text-coral-600">
              {t(formError)}
            </p>
          ) : null)}
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title={t(`删除${title}`)}
        description={
          t(<>
            <p>{t("确定删除「")}{t(deleting ? rowLabel(deleting) : '')}{t("」吗？该操作不可撤销。")}</p>
            <p className="text-xs text-ink-400">{t("删除后门户将不再展示该内容。")}</p>
          </>)
        }
        loading={deletingBusy}
        onConfirm={() => void handleDelete()}
        onClose={() => {
          if (!deletingBusy) setDeleting(null)
        }}
      />
    </Card>
  )
}
