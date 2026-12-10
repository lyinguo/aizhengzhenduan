/** 站点设置子页签：按 key 覆盖更新，value 为任意 JSON。 */
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import { Pencil, Plus } from 'lucide-react'
import { api } from '../../lib/api'
import { Button, Card, EmptyState, ErrorNotice, Field, Input, Modal, Spinner, Textarea, pushToast } from '../ui'
import { DataTable } from './DataTable'
import type { SiteSettingItem } from './types'
import { errorMessage } from './utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


function preview(value: unknown): string {
  const text = JSON.stringify(value)
  if (!text) return '—'
  return text.length > 140 ? `${text.slice(0, 140)}…` : text
}

export function PortalSettingsTab({ onChanged }: { onChanged: () => void | Promise<void> }) {
  useI18n()
  const formId = useId()
  const [items, setItems] = useState<SiteSettingItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [keyText, setKeyText] = useState('')
  const [jsonText, setJsonText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const data = await api.get<{ items: SiteSettingItem[] }>('/admin/portal/settings')
      setItems(data.items ?? [])
      setError(null)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const openCreate = () => {
    setEditingKey(null)
    setKeyText('')
    setJsonText('{}')
    setFormError(null)
    setModalOpen(true)
  }

  const openEdit = (item: SiteSettingItem) => {
    setEditingKey(item.key)
    setKeyText(item.key)
    setJsonText(JSON.stringify(item.value ?? {}, null, 2))
    setFormError(null)
    setModalOpen(true)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const key = keyText.trim()
    if (!key) {
      setFormError('请填写设置项标识')
      return
    }
    if (key.length > 64) {
      setFormError('设置项标识不能超过 64 个字符')
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonText)
    } catch {
      setFormError('内容需要是可解析的 JSON')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      await api.put(`/admin/portal/settings/${encodeURIComponent(key)}`, { value: parsed })
      pushToast('已保存站点设置', 'success')
      setModalOpen(false)
      await load(true)
      await onChanged()
    } catch (err) {
      setFormError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  let jsonHint: string | null = null
  try {
    JSON.parse(jsonText)
  } catch {
    jsonHint = 'JSON 无法解析，请检查括号与引号'
  }

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{t("站点设置")}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-400">
            {t("品牌、导航、首屏与页脚等结构化配置，按标识覆盖更新，暂不支持删除设置项。")}</p>
        </div>
        <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={openCreate}>
          {t("新建")}</Button>
      </div>

      {t(loading ? (
        <Spinner label={t("正在加载站点设置")} />
      ) : error ? (
        <ErrorNotice error={error} onRetry={() => void load()} />
      ) : (
        <DataTable
          columns={[
            {
              key: 'key',
              label: '标识',
              className: 'w-40',
              render: (row) => <span className="font-mono text-xs text-ink">{t(row.key)}</span>,
            },
            {
              key: 'value',
              label: '内容（JSON）',
              render: (row) => <p className="max-w-xl truncate font-mono text-xs text-ink-400">{t(preview(row.value))}</p>,
            },
          ]}
          rows={items}
          getRowKey={(row) => row.key}
          empty={<EmptyState title={t("暂无站点设置")} description={t("点击右上角「新建」添加第一个设置项。")} />}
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
      ))}

      <Modal
        open={modalOpen}
        title={t(editingKey ? `编辑设置项：${editingKey}` : '新建设置项')}
        onClose={() => {
          if (!saving) setModalOpen(false)
        }}
        size="lg"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                if (!saving) setModalOpen(false)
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
          <Field label={t("设置项标识")} required hint={editingKey ? '创建后不可修改' : '如 brand、nav、hero、footer'}>
            <Input
              value={keyText}
              disabled={saving || Boolean(editingKey)}
              maxLength={64}
              onChange={(event) => setKeyText(event.target.value)}
            />
          </Field>
          <Field label={t("内容（JSON）")} required>
            <Textarea
              value={jsonText}
              disabled={saving}
              spellCheck={false}
              onChange={(event) => setJsonText(event.target.value)}
              className="min-h-[220px] font-mono text-xs leading-relaxed"
            />
            <span className={`mt-1 block text-xs ${jsonHint ? 'text-coral-600' : 'text-ink-300'}`}>
              {t(jsonHint ?? 'JSON 可解析')}
            </span>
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
