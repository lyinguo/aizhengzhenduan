import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api } from '../../lib/api'
import { PLATFORM_NAME } from '../../lib/branding'
import { presetTitles } from '../../lib/clinicalPresentation'
import { t } from '../../lib/i18n'
import { portalTitle } from '../../lib/portalTitles'
import { Button, Card, Input, Textarea, pushToast } from '../ui'
import type { PortalPayload, PortalRaw } from './types'
import { errorMessage } from './utils'

type Props = {
  raw: PortalRaw
  onChanged: () => Promise<void>
  onDirty: (key: string, dirty: boolean) => void
}
type Field = { key: string; label: string; value: string; required?: boolean; multiline?: boolean; limit?: number }

function TextCard({ title, hint, fields, save, onChanged, onDirty }: Pick<Props, 'onChanged' | 'onDirty'> & {
  title: string; hint: string; fields: Field[]
  save: (patch: Record<string, string>) => Promise<unknown>
}) {
  const [patch, setPatch] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dirty = Object.keys(patch).length > 0
  function update(next: Record<string, string>) {
    setPatch(next)
    setError('')
    onDirty(title, Object.keys(next).length > 0)
  }
  async function submit() {
    setBusy(true)
    try {
      await save(Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, value.trim()])))
      onDirty(title, false)
      pushToast(t('已保存到门户'), 'success')
      await onChanged()
      setPatch({})
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return <Card>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (dirty && !busy) void submit() }}>
      <div>
        <h2 className="font-semibold">{t(title)}</h2>
        <p className="mt-1 text-sm text-ink-500">{t(hint)}</p>
      </div>
      {fields.map(field => {
        const Control = field.multiline ? Textarea : Input
        return <label key={field.key} className="grid gap-2 text-sm">
          {t(field.label)}
          <Control disabled={busy} maxLength={field.limit} value={patch[field.key] ?? field.value}
            required={field.required} onChange={event => {
              const next = { ...patch, [field.key]: event.target.value }
              if (event.target.value === field.value) delete next[field.key]
              update(next)
            }} />
        </label>
      })}
      {error && <p role="alert" className="text-sm text-coral-600">{error}</p>}
      <div className="flex justify-end gap-2">
        {dirty && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => update({})}>{t('撤销修改')}</Button>}
        <Button type="submit" size="sm" loading={busy}
          disabled={!dirty || fields.some(f => f.required && !(patch[f.key] ?? f.value).trim())}>{t('保存')}</Button>
      </div>
    </form>
  </Card>
}

export function PortalText({ raw, ...callbacks }: Props) {
  return <div className="grid items-start gap-4 lg:grid-cols-2">
    {(['brand', 'footer'] as const).map(key => {
      const current = raw.settings[key] ?? {}
      const brand = key === 'brand'
      const field = brand ? 'name_zh' : 'copyright'
      const title = brand ? '门户名称' : '页脚文字'
      if (typeof current !== 'object' || Array.isArray(current)) {
        return <Card key={key}>{t(title)} · {t('格式异常，请在高级维护中检查站点设置。')}</Card>
      }
      const value = (current as Record<string, unknown>)[field]
      return <TextCard key={key} title={title} {...callbacks}
        hint={brand ? '显示在门户左上角，留空使用默认平台名称。' : '显示在门户底部，留空隐藏页脚。'}
        fields={[{ key: field, label: brand ? '显示名称' : '版权信息', value: typeof value === 'string' ? value : '' }]}
        save={patch => api.put('/admin/portal/settings/' + key, { value: { ...current, ...patch } })} />
    })}
    <p className="text-xs text-ink-500 lg:col-span-2">{t('默认平台名称')} · {PLATFORM_NAME}</p>
  </div>
}

export function OverviewText({ raw, ...callbacks }: Props) {
  return <div className="grid items-start gap-4 lg:grid-cols-2">
    {(['coverage', 'annotations'] as const).map(key => {
      const section = raw.sections.find(s => s.key === key)
      const title = key === 'coverage' ? '器官与癌种' : '标注统计'
      if (!section?.visible) return <Card key={key}>{t(title)} · {t('当前使用默认标题，可在高级维护中检查区块设置。')}</Card>
      const fields: Field[] = [{ key: 'title', label: '栏目标题', required: true, value: portalTitle(key, section.title), limit: 255 }]
      if (key === 'annotations') fields.push(
        { key: 'subtitle', label: '副标题', value: section.subtitle || '', limit: 512 },
        { key: 'body', label: '图表说明', value: section.body || '', multiline: true },
      )
      return <TextCard key={section.id} title={title} fields={fields} {...callbacks}
        hint={key === 'coverage' ? '显示在器官列表上方。' : '显示在标注统计图表旁。'}
        save={patch => api.patch('/admin/portal/sections/' + section.id, patch)} />
    })}
  </div>
}

export function PublishedExamples({ data }: { data: PortalPayload }) {
  return <Card className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{t('当前公开的切片')}</h2>
      <Link className="text-sm font-medium text-pine-700 hover:underline" to="/console/releases?environment=portal_demo">{t('管理演示模型')} →</Link>
    </div>
    {!data.demo_slides?.length && <p className="text-sm text-ink-500">{t('暂无公开切片')}</p>}
    {data.demo_slides?.map(slide => <div key={slide.slide_id} className="space-y-3">
      <p className="break-words text-sm font-medium">{slide.title}</p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
        {Object.entries(presetTitles).map(([kind, label]) =>
          slide.result_kinds.includes(kind) ?
            <a className="flex items-center justify-between gap-2 rounded-xl border border-sand-300 p-3 text-sm text-pine-700 hover:bg-pine-50"
              key={kind} href={'/viewer/' + encodeURIComponent(slide.slide_id) + '?model=' + kind} target="_blank" rel="noreferrer">
              {t(label)}<ExternalLink size={15} />
            </a> :
            <span key={kind} className="rounded-xl bg-sand-50 p-3 text-sm text-ink-500">{t(label)} · {t('暂无结果')}</span>)}
      </div>
    </div>)}
    <p className="text-sm text-ink-500">{t('点击模型查看已公开的结果。后台新识别的结果不会自动替换演示。')}</p>
  </Card>
}
