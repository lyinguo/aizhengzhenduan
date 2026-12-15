import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { Button, ErrorNotice } from '../ui'

const parts = ['train', 'val', 'test'] as const
const titles = { train: '训练集', val: '验证集', test: '测试集' }
type Counts = Record<typeof parts[number], number>
type Preview = {
  current: Counts
  splits: Counts
  groups: number
  changed: number
  preview_id: string
  classes: (Counts & { label: string })[]
}
type Props = {
  url: string
  tests: number
  busy: boolean
  run: (fn: () => Promise<unknown>) => Promise<void>
  close: () => void
}

export default function DatasetSplit({ url, tests, busy, run, close }: Props) {
  const [keep, setKeep] = useState(tests > 0)
  const [percent, setPercent] = useState<string[]>(tests ? ['80', '20'] : ['70', '15', '15'])
  const [seed, setSeed] = useState(42)
  const [response, setResponse] = useState<{ key: string; plan?: Preview; error?: unknown }>()
  const values = percent.map(Number)
  const sum = values.reduce((a, b) => a + b, 0)
  const valid = Math.abs(sum - 100) < 0.00001 && values.every(x => x > 0 && x < 100)
  const key = JSON.stringify({ train: values[0]/100, val: values[1]/100, test: keep ? 0 : values[2]/100, keep_test: keep, seed })
  const current = response?.key === key && valid ? response : null
  const preview = current?.plan
  useEffect(() => {
    if (!valid) return
    let active = true
    const timer = window.setTimeout(() => {
      api.post<Preview>(url + '/split/preview', JSON.parse(key))
        .then(plan => { if (active) setResponse({ key, plan }) })
        .catch(error => { if (active) setResponse({ key, error }) })
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [url, key, valid])

  const total = preview && parts.reduce((sum, p) => sum + preview.splits[p], 0)
  return (
    <fieldset disabled={busy} className="space-y-4 rounded-xl border border-sand-300 bg-sand-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-ink">{t('调整样本比例')}</h3>
        {tests > 0 && <label className="flex items-center gap-2">
          <input type="checkbox" className="accent-pine-700" checked={keep}
            onChange={e => {
              setKeep(e.target.checked)
              setPercent(e.target.checked ? ['80', '20'] : ['70', '15', '15'])
            }} />
          {t('保留现有测试集')}（{tests}）
        </label>}
      </div>
      <p className="text-xs text-ink-500">{keep
        ? t('仅调整剩余样本的训练和验证比例。')
        : tests > 0 ? t('全部样本将重新分配，原测试样本可能用于训练。') : t('按全部样本计算比例。')}
        {t('同一来源不拆分，实际比例可能略有差异。')}</p>
      <div className="flex flex-wrap gap-2">
        {(keep ? [['80','20'],['90','10'],['70','30']] : [['70','15','15'],['80','10','10'],['60','20','20']]).map(choice =>
          <button key={choice.join('/')} type="button" aria-pressed={choice.join('/') === percent.join('/')}
            className="rounded-lg border border-sand-300 bg-white px-3 py-1 text-xs tabular-nums aria-pressed:border-pine-600 aria-pressed:text-pine-700"
            onClick={() => setPercent(choice)}>{choice.join(' / ')}</button>)}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {percent.map((value, i) => <label key={i} className="space-y-1 text-xs text-ink-600">
          <span className="block">{t(titles[parts[i]])}</span>
          <span className="flex items-center rounded-lg border border-sand-300 bg-white pr-3">
            <input type="number" aria-label={t(titles[parts[i]])} min="0.01" max="99.99" step="any"
              value={value} className="w-20 rounded-lg bg-transparent p-2 text-sm tabular-nums text-ink"
              onChange={e => setPercent(percent.map((v, j) => j === i ? e.target.value : v))} />%
          </span>
        </label>)}
        <Button variant="secondary" size="sm" onClick={() => setSeed(s => s + 1)} disabled={!valid || busy}>{t('换一组')}</Button>
      </div>
      {!valid ? <p role="alert" className="text-coral-600">{t('各项须大于 0，合计须为 100%')} · {t('当前合计')} {+sum.toFixed(3)}%</p>
        : current?.error ? <ErrorNotice error={current.error} onRetry={() => setSeed(s => s + 1)} />
        : preview && total ? <div className="space-y-3" aria-live="polite">
          <div className="grid grid-cols-3 gap-2">
            {parts.map(p => <div key={p} className="rounded-lg border border-sand-200 bg-white p-3">
              <div className="text-xs text-ink-500">{t(titles[p])}</div>
              <div className="mt-1 tabular-nums"><span className="text-ink-500">{preview.current[p]} → </span>
                <strong className="text-base text-pine-700">{preview.splits[p]}</strong></div>
              <div className="text-xs text-ink-500">{+(100*preview.splits[p]/total).toFixed(1)}%</div>
            </div>)}
          </div>
          <p className="text-xs text-ink-600">{preview.groups} {t('个来源组')} · {preview.changed} {t('个样本将调整用途')}</p>
          {preview.classes.length > 0 && <details>
            <summary className="cursor-pointer text-pine-700">{t('查看各类别分布')}</summary>
            <div className="max-h-56 overflow-auto"><table className="mt-2 w-full text-right text-xs tabular-nums">
              <thead><tr><th className="text-left">{t('类别')}</th>{parts.map(p => <th key={p}>{t(titles[p])}</th>)}</tr></thead>
              <tbody>{preview.classes.map(row => <tr key={row.label} className="border-b border-sand-200">
                <td className="py-2 text-left">{row.label}</td>
                {parts.map(p => <td className={row[p] ? '' : 'text-coral-600'} key={p}>{row[p]}</td>)}
              </tr>)}</tbody>
            </table></div>
          </details>}
          {preview.classes.some(row => parts.some(p => !row[p])) && <p className="text-xs text-amber-700">
            {t('部分集合缺少类别，请查看分布，尝试换一组或补充独立来源。')}</p>}
        </div> : <p role="status">{t('正在计算划分方案…')}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy || !preview?.changed} onClick={() => {
          if (!preview?.changed) return
          void run(async () => {
            try {
              await api.post(url + '/split', { ...JSON.parse(key), preview_id: preview.preview_id })
              close()
            } catch (error) {
              setResponse({ key, error })
              throw error
            }
          })
        }}>{t('应用划分')}</Button>
        <Button variant="secondary" disabled={busy} onClick={close}>{t('取消')}</Button>
        <span className="text-xs text-ink-500">{t('只修改当前草稿，已保存的版本保持不变。')}</span>
      </div>
    </fieldset>
  )
}
