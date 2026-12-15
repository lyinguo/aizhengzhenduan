import { CheckCircle2, CircleAlert, Clock3, Database, Cpu } from 'lucide-react'
import { t } from '../../lib/i18n'
import { formatDateTime } from './data-format'
import { comparisonScale, formatScore, lowerBetter, measures, metricChange, metricChecks, progressInfo, ratio, repeatsMae } from '../../lib/evaluationProgress'

function Verdict({ ok }: { ok: boolean }) {
  const Icon = ok ? CheckCircle2 : CircleAlert
  return <span className={'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs ' +
    (ok ? 'bg-pine-50 text-pine-700' : 'bg-amber-50 text-amber-800')}>
    <Icon size={14} />{t(ok ? '通过' : '未通过')}
  </span>
}

function elapsed(row: any) {
  const time = (iso: string) => Date.parse(iso.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? '' : 'Z'))
  const seconds = Math.round((time(row.finished_at) - time(row.created_at)) / 1000)
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  return [seconds >= 3600 ? Math.floor(seconds / 3600) + t('小时') : '',
    seconds >= 60 ? Math.floor(seconds / 60) % 60 + t('分钟') : '', seconds % 60 + t('秒')].filter(Boolean).join(' ')
}

export function EvaluationStatus({ row }: { row: any }) {
  const p = row.result?.progress
  const info = progressInfo(row.state, p)
  return <span>{t(info.label)}{info.percent != null && row.state === 'running' ? ' · ' + info.percent + '%' : ''}</span>
}

function ProgressPanel({ row }: { row: any }) {
  const p = row.result?.progress
  const { phase, percent } = progressInfo(row.state, p)
  const stale = row.state === 'running' && p?.updated_at && Date.now() - Date.parse(p.updated_at) > 90000
  return <section className="space-y-4 rounded-xl border border-pine-100 bg-pine-50/50 p-4">
    <h3 role="status" className="font-semibold text-pine-700"><EvaluationStatus row={row} /></h3>
    {row.state === 'queued' && <p>{t('轮到本任务后自动开始，无需重复提交。')}</p>}
    {p?.test_samples > 0 && <>
      <p>{t(p.compare ? '用同一批测试样本分别检查当前版本和对照版本，再按设定标准判定。' : '只测试当前版本，按设定标准判定。')}</p>
      {['current', ...(p.compare ? ['baseline'] : [])].map(key => {
        const count = p[key] || 0
        return <div key={key}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className={phase === key ? 'font-semibold' : ''}>{t(key === 'current' ? '当前版本' : '对照版本')}</span>
            <span className="tabular-nums">{count.toLocaleString()} / {p.test_samples.toLocaleString()}</span>
          </div>
          <div role="progressbar" aria-label={t(key === 'current' ? '当前版本' : '对照版本')} aria-valuenow={count}
            aria-valuemax={p.test_samples} className="h-2 overflow-hidden rounded-full bg-sand-200">
            <div className="h-full rounded-full bg-pine-600 transition-all" style={{ width: 100 * count / p.test_samples + '%' }} />
          </div>
        </div>
      })}
    </>}
    {percent === 100 && <p>{t('样本已处理完，正在等待最终判定。')}</p>}
    {p?.updated_at && <p className="text-xs text-ink-500">{t('进度更新')} · {formatDateTime(p.updated_at)}</p>}
    {stale && <p role="alert" className="text-amber-800">{t('已超过 90 秒没有新进度，请检查评估进程。')}</p>}
  </section>
}

function Score({ name, report }: { name: string; report: any }) {
  const [title, rule, help] = measures[name]
  const value = report.metrics[name]
  const baseline = report.baseline?.[name]
  const threshold = report.policy?.[rule]
  const change = metricChange(name, value, baseline)
  const { absolute, relative, passed } = metricChecks(name, report)
  const allowance = report.policy?.max_regression
  const amount = (n: number) => ratio(name) ? (n*100).toFixed(2) + ' ' + t('个百分点') : formatScore(name,n)
  const scale = comparisonScale(name, [value, baseline, threshold])
  const lower = lowerBetter(name)
  const bar = (label: string, n: number, color: string) => <div className="grid grid-cols-[auto_1fr_auto] items-center gap-3 text-xs">
    <span className="text-ink-500">{t(label)}</span>
    <div className="relative h-2.5 rounded-full bg-sand-100" aria-hidden>
      <div className={'absolute h-full rounded-full ' + color}
        style={{left: Math.min(scale(0),scale(n)) + '%',width: Math.abs(scale(n)-scale(0)) + '%'}} />
      {Number.isFinite(threshold) && <div className="absolute -top-1 h-[18px] border-l-2 border-dashed border-ink-500" style={{ left: scale(threshold)+'%' }} />}
    </div>
    <strong className="w-20 text-right tabular-nums">{formatScore(name,n)}</strong>
  </div>
  return <section className="space-y-3 rounded-xl border border-sand-300 bg-white p-4">
    <div className="flex items-center justify-between gap-2">
      <h4 className="font-semibold">{t(title)}</h4>
      {passed !== undefined && <Verdict ok={passed} />}
    </div>
    <p className="text-xs leading-relaxed text-ink-500">{t(help)}</p>
    {bar('当前版本',value,'bg-pine-600')}
    {change && bar('对照版本',baseline,'bg-slate-400')}
    <div className="space-y-1 border-t border-sand-200 pt-2 text-xs leading-relaxed text-ink-600">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span>{t(lower ? '越低越好' : '越高越好')}</span>
        {change && <strong>{t('与对照版本相比')} · {t(change.label)}
          {change.delta !== 0 && ' (' + (change.delta > 0 ? '+' : '−') + amount(Math.abs(change.delta)) + ')'}
        </strong>}
      </div>
      {Number.isFinite(threshold) && <p className={absolute === false ? 'text-amber-800' : ''}>
        {t('达标线')} {lower ? '≤' : '≥'} {formatScore(name,threshold)}
        {absolute === false && ' · ' + t(lower ? '超过上限' : '低于下限')}
      </p>}
      {typeof relative === 'boolean' && <p className={relative ? '' : 'text-amber-800'}>
        {Number.isFinite(allowance) && t(lower ? '允许上升' : '允许下降') + ' ≤ ' + amount(allowance) + ' · '}
        {t(relative ? '变化在允许范围内' : '退步超出允许范围')}
      </p>}
    </div>
  </section>
}

export default function EvaluationReport({ row }: { row: any }) {
  const result = row.result || {}
  const policy = result.policy || row.policy || {}
  const count = result.test_samples ?? result.progress?.test_samples
  const keys = Object.keys(measures).filter(k => Number.isFinite(result.metrics?.[k]))
  const scores = keys.filter(k => metricChecks(k,result).passed !== undefined)
  const extra = keys.filter(k => !scores.includes(k) &&
    !(k === 'loss' && repeatsMae(result.metrics) && (!result.baseline || repeatsMae(result.baseline))))
  const gates = result.gates || {}
  const support = result.metrics?.per_class?.map((item: any) => item.support_pixels ?? item.support) || []
  const issue = row.state === 'failed'
  return <div className="space-y-4 text-sm">
    <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-xl bg-sand-100 p-4 text-ink-500">
      <span className="inline-flex min-w-0 items-center gap-2"><Database size={16} className="shrink-0" />
        <span className="break-words" translate="no">{[row.dataset_name,row.dataset_version].filter(Boolean).join(' · ')}</span>
      </span>
      {count != null && <strong className="whitespace-nowrap">{t('测试样本')} {count.toLocaleString()}</strong>}
      <span className="inline-flex items-center gap-2"><Cpu size={16} />{policy.device === 'cuda' ? 'GPU' : policy.device === 'cpu' ? 'CPU' : '—'}</span>
      <span className="inline-flex items-center gap-2"><Clock3 size={16} />
        {row.finished_at ? t('提交至完成') + ' ' + elapsed(row) : t('提交时间') + ' ' + formatDateTime(row.created_at)}</span>
    </div>
    {issue && <div role="alert" className="rounded-lg bg-coral-50 p-3 text-coral-600">
      {result.progress && <p>{t('中断阶段')} · <EvaluationStatus row={row} /></p>}
      <p className="break-words">{row.error}</p>
    </div>}
    {['queued','running'].includes(row.state) && <ProgressPanel row={row} />}
    {result.metrics && <>
      <h3 className="font-semibold">{t('独立测试集')} · {t('分项结果')}</h3>
      <p className="text-ink-500">{t(result.baseline
        ? result.baseline_definition?.startsWith('same initial') ? '训练时用验证集选轮次。本次用同一份独立测试集对比微调前后的权重。' : '两个版本使用同一份测试集。'
        : '这次只测试了当前版本，没有对照结果。')}</p>
      <div className="grid gap-3 lg:grid-cols-2">
        {scores.map(k => <Score key={k} name={k} report={{...result,policy}} />)}
      </div>
      {typeof gates.class_support === 'boolean' && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sand-300 p-4">
        <span>{t('每类最低样本或像素数')} ≥ {policy.min_class_support}
          {support.length > 0 && support.every(Number.isFinite) && ' · ' + t('实际最少') + ' ' + Math.min(...support)}</span>
        <Verdict ok={gates.class_support} />
      </div>}
      {extra.length > 0 && <details><summary className="cursor-pointer text-ink-500">{t('其他指标')}</summary>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">{extra.map(k => <Score key={k} name={k} report={result} />)}</div>
      </details>}
    </>}
  </div>
}
