import { previewNarrative } from './analysisNotices'
import { useCallback, useEffect, useState } from 'react'
import { ApiError, api, apiFetch, apiUrl, withToken } from '../lib/api'
import { downloadBlob } from '../lib/download'
import { Button, ErrorNotice } from '../components/ui'
import { scopeForRoi } from './useScopedStatistics'
import { reportPrintUrl } from './reportPrint'
import { loadReportLanguage } from './reportLoading'
import InterpretationPanel, { type InterpretationPanelProps } from './InterpretationPanel'
import { ANALYSIS_MODELS } from './types'
import type { JobResult, RoiRect, ViewerSource } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface ReportItem {
  id: string
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'expired'
  created_at: string
  elapsed_seconds?: number
  progress?: { stage: keyof typeof STAGES; done: number; total: number; characters?: number } | null
  error_message?: string
  scope: { type: string }
}
interface ReportDetail extends ReportItem {
  result?: {
    engine: string
    narrative: string
    clinical_context: string
    disclaimer: string
    measurements?: Array<{ evidence_id: string; kind: string; label: string; value: number; unit: string }>
    provenance?: { model_requested: string; weights_sha256?: string; prompt_version: string; request_sha256: string;
      response_id: string; location: string; usage?: Record<string, number>; requires_human_review: boolean;
      source_evidence: Array<{ evidence_id: string; job_id: string }> } | null
    evidence: Array<{ index: number; kind: string; caption: string; geometry: Record<string, number>;
      selection?: { description: string; method: string; metric: string; source_job_id: string; score: number; score_unit: string; limitation: string } }>
    evidence_notes?: Array<{ job_id: string; kind: string; reason: string }>
    translation?: { source_report_sha256: string; machine_translation: boolean; requires_review: boolean }
  } | null
}
const STATES = { queued: '排队中', running: '生成中', succeeded: '已完成', failed: '失败', expired: '已过期' }

const STAGES = { memory: '报告等待主机内存，释放后自动生成', statistics: '汇总分析指标', narrative: '生成并核对正文', revising: '初稿未通过校验，正在重新生成', evidence: '筛选局部证据', saving: '整理并保存报告' }
const pending = (item?: ReportItem | null) => item?.state === 'running' || item?.state === 'queued'

function ReportStatus({ item }: { item: ReportItem }) {
  const progress = item.progress
  const seconds = item.elapsed_seconds
  return <div role="status" className="space-y-1 rounded-lg bg-pine-50 p-2 text-xs text-pine-800">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <strong>{progress?.stage === 'narrative' && !progress.characters
        ? t('正在准备报告正文') : t(progress ? STAGES[progress.stage] : STATES[item.state])}
        {progress && progress.total > 0 ? ` · ${progress.done}/${progress.total}` : null}</strong>
      {progress?.characters ? <span>{t('已接收')} {progress.characters} {t('字符')}</span> : null}
      {seconds != null ? <span className="tabular-nums">{t(pending(item) ? '已等待' : '总耗时')} {Math.floor(seconds / 60)}{t('分')}{seconds % 60}{t('秒')}</span> : null}
    </div>
    <p>{new Date(item.created_at).toLocaleString()} · {t(item.scope.type === 'roi' ? '局部区域' : '整张切片')}</p>
    {pending(item) ? <p>{t('离开页面后仍会继续，返回报告页可查看进度。')}</p> : null}
  </div>
}

export default function ReportPanel({ source, roi, results, onLocateEvidence, quick }: { source: ViewerSource; roi: RoiRect | null; results: JobResult[];
  quick: InterpretationPanelProps
  onLocateEvidence?: (geometry: Record<string, number>, kind: string) => void }) {
  const { locale } = useI18n()
  const [showOriginal, setShowOriginal] = useState(false)
  const [translationFallback, setTranslationFallback] = useState(false)
  const [loadingReport, setLoadingReport] = useState(false)
  const reportText = <T,>(value: T): T => showOriginal ? value : t(value)
  const [reconnecting, setReconnecting] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [items, setItems] = useState<ReportItem[]>([])
  const [selected, setSelected] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [detail, setDetail] = useState<ReportDetail | null>(null)
  const [context, setContext] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [engine, setEngine] = useState('rule-based-v1')
  const [external, setExternal] = useState(false)
  const [configured, setConfigured] = useState(false)
  const [view, setView] = useState<'quick' | 'report'>(quick.loading ? 'quick' : 'report')
  const [submitting, setSubmitting] = useState(false)
  useEffect(() => { if (quick.loading) setView('quick') }, [quick.loading])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [confirmId, setConfirmId] = useState('')
  const included = [...new Set(results.map(r => r.kind))].map(kind => t(ANALYSIS_MODELS.find(m => m.kind === kind)?.title || kind))
  const refresh = useCallback(async (offset = 0) => {
    setHistoryLoading(true)
    try {
      const data = await api.get<{ items: ReportItem[]; next_offset?: number | null }>('/reports', { slide_id: source.slideId, offset })
      setItems(prev => offset ? [...prev, ...data.items.filter(i => !prev.some(p => p.id === i.id))] : data.items)
      setNextOffset(data.next_offset ?? null)
      if (!offset) setSelected(current => data.items.some(i => i.id === current) ? current : data.items.find(pending)?.id || data.items[0]?.id || '')
    } finally { setHistoryLoading(false) }
  }, [source.slideId])
  useEffect(() => {
    setSelected(''); setDetail(null); setItems([]); setContext(''); setError(null); setTranslationFallback(false)
    void refresh().catch(setError)
    api.get<{ report_service?: { engine: string; configured: boolean; external_transmission: boolean } }>('/capabilities')
      .then((data) => { setEngine(data.report_service?.engine || 'rule-based-v1'); setExternal(!!data.report_service?.external_transmission); setConfigured(!!data.report_service?.configured) })
      .catch(() => { setEngine('rule-based-v1'); setExternal(false); setConfigured(false) })
  }, [refresh])
  useEffect(() => {
    if (!selected) { setDetail(null); setLoadingReport(false); setReconnecting(false); return }
    let stopped = false
    let timer = 0
    const poll = async () => {
      try {
        const loaded = await loadReportLanguage(language => api.get<ReportDetail>(`/reports/${selected}`, { language }), showOriginal ? undefined : locale)
        if (stopped) return
        const data = loaded.data
        if (loaded.originalFallback) { setTranslationFallback(true); setShowOriginal(true) }
        setReconnecting(false)
        setDetail(data)
        setItems(previous => previous.map(item => item.id === data.id
          ? { ...item, state: data.state, elapsed_seconds: data.elapsed_seconds, progress: data.progress } : item))
        if (pending(data)) timer = window.setTimeout(poll, 2000)
      } catch (err) {
        if (stopped) return
        if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
          setReconnecting(false)
          setError(err)
        } else {
          setReconnecting(true)
          timer = window.setTimeout(poll, 4000)
        }
      }
      finally { if (!stopped) setLoadingReport(false) }
    }
    setDetail(null); setError(null); setReconnecting(false); setLoadingReport(true)
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [selected, refresh, loadAttempt, locale, showOriginal])
  const create = async () => {
    setView('report')
    setConfirmId('')
    const active = items.find(pending)
    if (active) { setSelected(active.id); setLoadAttempt(value => value + 1); return }
    setBusy(true); setSubmitting(true); setError(null)
    try {
      const data = await api.post<ReportItem>('/reports', { slide_id: source.slideId, job_ids: results.map((r) => r.job_id),
        scope: scopeForRoi(roi), clinical_context: context })
      setSelected(data.id)
      setDetail(null)
      setNextOffset(offset => offset === null ? null : offset + 1)
      setShowOriginal(false)
      setTranslationFallback(false)
      setItems(previous => [data, ...previous.filter(item => item.id !== data.id)])
    } catch (err) { setError(err) } finally { setBusy(false); setSubmitting(false) }
  }
  const current = detail?.id === selected ? detail : items.find(item => item.id === selected)
  const remove = async (id: string) => {
    setBusy(true); setError(null)
    try {
      await api.del(`/reports/${id}`)
      const remaining = items.filter(item => item.id !== id)
      setItems(remaining)
      setNextOffset(offset => offset === null ? null : Math.max(0, offset - 1))
      if (selected === id) {
        setDetail(null); setTranslationFallback(false); setShowOriginal(false)
        setSelected(remaining[0]?.id || '')
      }
      setConfirmId('')
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const exportFile = async (format: 'pdf' | 'md' | 'html') => {
    setBusy(true); setError(null)
    try {
      const response = await apiFetch<Response>(`/reports/${selected}/export`, { query: { format, language: showOriginal ? undefined : locale }, raw: true })
      downloadBlob(await response.blob(), `lamina-report-${selected}-${showOriginal ? 'original' : locale}.${format}`)
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  return (
    <section className="space-y-3 border-t border-sand-300 pt-4" aria-label={t("科研报告与历史")}>
      <div className="grid grid-cols-2 gap-2">
        <Button variant={view === 'quick' ? 'primary' : 'secondary'} loading={quick.loading}
          disabled={!results.length || quick.loading} onClick={() => { setView('quick'); quick.onInterpret() }}>
          {t('快速解读')}
        </Button>
        <Button variant={view === 'report' ? 'primary' : 'secondary'}
          disabled={busy || historyLoading || (!results.length && !items.some(pending)) || (view === 'report' && pending(current))}
          onClick={() => void create()}>
          {t(items.some(pending) ? (view === 'report' && pending(current) ? STATES[current!.state] : '查看生成进度') : '生成报告')}
        </Button>
      </div>
      <details className="text-xs text-ink-500">
        <summary className="cursor-pointer">{t(roi ? '当前 ROI' : '整张切片')} · {t('可用分析结果')} {included.length}</summary>
        <p className="mt-1 leading-relaxed">{included.join('、') || t('暂无分析结果')}</p>
        <p>{t('仅使用已保存的分析结果，不会启动新识别。')}</p>
      </details>
      <details className="text-xs text-ink-500"><summary className="cursor-pointer">{t('补充资料与生成设置')}</summary>
      <p className="mt-2">{t('生成引擎')}：{engine}</p>
      <label className="block text-xs">{t("补充资料（可选，未经核验）")}<textarea aria-label={t("补充临床资料")} maxLength={4000} value={context} onChange={(event) => setContext(event.target.value)}
          className="mt-1 w-full rounded-lg border border-sand-300 bg-white p-2" rows={3} />
      </label>
      </details>
      <p className="text-[11px] text-ink-400">{t(configured ? (external ? '生成报告时，当前统计与补充资料会发送至管理员配置的解读服务。' : '本机语言模型依据已有分析证据生成报告；资料不发送到外部模型服务，内容须人工复核。') : '当前使用本机规则引擎整理已有指标，未配置生成式模型；补充资料仅原样记录。')}</p>
      <details className="text-xs"><summary className="cursor-pointer text-ink-500">{t('历史报告')} · {items.length}{nextOffset !== null ? '+' : ''}</summary>
        <div className="mt-2 flex items-center justify-between text-xs"><span>{t('长期保存，可手动删除')}</span>
          <Button size="sm" variant="ghost" disabled={busy || historyLoading} onClick={() => void refresh().catch(setError)}>{t('刷新')}</Button>
        </div>
        <div className="max-h-56 space-y-1 overflow-auto">
          {!items.length && !historyLoading && <p className="text-ink-400">{t('暂无历史报告')}</p>}
          {items.map(item => <div key={item.id} className={`rounded-lg border p-2 ${selected === item.id && view === 'report' ? 'border-pine-600' : 'border-sand-300'}`}>
            <div className="flex items-center gap-2">
              <button type="button" disabled={busy} onClick={() => {
                setView('report'); setConfirmId(''); setError(null); setSelected(item.id); setDetail(null)
                setShowOriginal(false); setTranslationFallback(false); setLoadAttempt(v => v + 1)
              }} className="min-w-0 flex-1 text-left text-xs">
                {t(STATES[item.state])} · {t(item.scope.type === 'roi' ? '局部区域' : '整张切片')}<br />{new Date(item.created_at).toLocaleString()}
              </button>
              {!pending(item) && <button type="button" disabled={busy} className="p-1 text-coral-600" onClick={() => setConfirmId(item.id)}>{t('删除')}</button>}
            </div>
            {confirmId === item.id && <div className="space-y-2 pt-2">
              <p>{t('删除这份报告和证据图？原切片及分析结果将保留。')}</p>
              <button type="button" className="mr-4 text-coral-600" disabled={busy} onClick={() => void remove(item.id)}>{t('确认删除')}</button>
              <button type="button" disabled={busy} onClick={() => setConfirmId('')}>{t('取消')}</button>
            </div>}
          </div>)}
          {nextOffset !== null && <Button variant="ghost" size="sm" disabled={busy || historyLoading}
            onClick={() => void refresh(nextOffset).catch(setError)}>{t('加载更多')}</Button>}
        </div>
      </details>
      {error ? <ErrorNotice error={error} /> : null}
      {view === 'quick' ? <InterpretationPanel {...quick} /> : submitting ? <p role="status">{t('正在提交报告…')}</p> : <>
      {current ? <ReportStatus item={current} /> : null}
      {reconnecting ? <p role="status" className="text-xs text-coral-600">{t('暂时无法获取报告状态，正在自动重试。')}</p> : null}
      {detail?.result && (locale !== 'zh' || showOriginal) ? <Button size="sm" variant="ghost" onClick={() => { setTranslationFallback(false); setShowOriginal(value => !value) }}>{t(showOriginal ? '返回当前语言' : '查看原文')}</Button> : null}
      {translationFallback ? <p role="status" className="text-xs text-coral-600">{t('语言版本暂不可用，已显示已保存原文；可重试当前语言。')}</p> : null}
      {loadingReport && !pending(current) ? <p role="status" className="text-xs text-ink-400">{t('正在加载报告及语言版本…')}</p> : null}
      {detail?.error_message ? <p role="alert" className="text-xs text-coral-600">{t(detail.error_message.startsWith('REPORT_MODEL_TIMEOUT')
        ? '报告生成超时。可先查看快速解读，或点击生成报告重试。' : detail.error_message)}</p> : null}
      {t(detail?.result ? <article className="space-y-3" aria-label={t("完整报告预览")}>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => void exportFile('pdf')}>{t('导出 PDF')}</Button>
          <a className="rounded-lg border border-pine-600 px-3 py-1 text-xs text-pine-700" href={reportPrintUrl(selected, showOriginal ? undefined : locale)} target="_blank" rel="noopener noreferrer">{t('打印报告')}</a>
          <details className="text-xs"><summary className="cursor-pointer text-ink-500">{t('其他格式')}</summary>
            <div className="mt-2 flex gap-2">{(['md', 'html'] as const).map(format => <Button key={format} size="sm" disabled={busy} onClick={() => void exportFile(format)}>{format.toUpperCase()}</Button>)}</div>
          </details>
        </div>
        {detail.result.translation?.machine_translation ? <p className="text-xs text-ink-500">{t('机器翻译须人工复核，原始报告已保留。')}</p> : null}
        <p className="whitespace-pre-wrap text-xs leading-relaxed">
          {showOriginal ? detail.result.narrative : t(previewNarrative(detail.result.narrative, t('结果提示')))}
        </p>
        {detail.result.measurements?.length ? <div className="overflow-auto">
          <h4 className="text-xs font-semibold">{t('原始分析指标')}</h4>
          <table className="mt-2 w-full text-left text-xs"><thead><tr><th>{t('证据')}</th><th>{t('指标')}</th><th>{t('数值')}</th></tr></thead>
            <tbody>{detail.result.measurements.map((row, i) => <tr key={i} className="border-t border-sand-200">
              <td className="py-1">{row.evidence_id}</td><td>{reportText(row.label)}</td><td>{row.value}{reportText(row.unit)}</td>
            </tr>)}</tbody></table>
        </div> : null}
        {detail.result.provenance ? <details className="rounded-lg border border-sand-300 p-2 text-xs">
          <summary className="cursor-pointer font-semibold">{t('生成追溯')}</summary>
          <dl className="mt-2 space-y-2 break-all">
            <div><dt>{t('生成模型')}</dt><dd>{detail.result.provenance.model_requested}</dd></div>
            <div><dt>{t('权重 SHA-256')}</dt><dd>{detail.result.provenance.weights_sha256 || '—'}</dd></div>
            <div><dt>{t('提示版本')}</dt><dd>{detail.result.provenance.prompt_version}</dd></div>
            <div><dt>{t('请求 SHA-256')}</dt><dd>{detail.result.provenance.request_sha256}</dd></div>
            <div><dt>{t('响应 ID')}</dt><dd>{detail.result.provenance.response_id}</dd></div>
            <div><dt>{t('来源分析任务')}</dt><dd>{detail.result.provenance.source_evidence.map((row) => `${row.evidence_id}: ${row.job_id}`).join(' · ')}</dd></div>
          </dl>
        </details> : null}
        {t(detail.result.clinical_context ? <p className="whitespace-pre-wrap text-xs">{t("补充资料（未经核验）：")}{reportText(detail.result.clinical_context)}</p> : null)}
        {detail.result.evidence_notes?.map((note) => <p key={note.job_id} className="text-xs text-ink-500">{t(note.kind)} · {reportText(note.reason)}</p>)}
        {t(detail.result.evidence.map((evidence) => <figure key={evidence.index} className="space-y-1">
          <img loading="lazy" alt={`${t(evidence.kind)} · ${t('局部复核图')}`} className="w-full rounded-lg"
            src={withToken(apiUrl(`/reports/${detail.id}/evidence/${evidence.index}.png`))} />
          <figcaption className="text-[11px] text-ink-500">{t(evidence.kind)} · {reportText(evidence.caption)}<br />
            X {t(evidence.geometry.min_x)} · Y {t(evidence.geometry.min_y)} · {t(evidence.geometry.max_x - evidence.geometry.min_x)} × {t(evidence.geometry.max_y - evidence.geometry.min_y)} px
          </figcaption>
          {evidence.selection ? <details className="space-y-1 text-[11px] text-ink-500"><summary className="cursor-pointer">{t('选择依据')}</summary>
            <p>{t('选择依据：')}{reportText(evidence.selection.description)}</p>
            <p>{t('来源分析任务')}：{evidence.selection.source_job_id}</p>
            <p>{t('窗口评分：')}{evidence.selection.score_unit === 'fraction' ? `${(evidence.selection.score * 100).toFixed(2)}%` : evidence.selection.score}</p>
            <p>{reportText(evidence.selection.limitation)}</p>
          </details> : null}
          {onLocateEvidence ? <Button size="sm" onClick={() => onLocateEvidence(evidence.geometry, evidence.kind)}>{t('定位证据区域')}</Button> : null}
        </figure>))}
        {showOriginal && <p className="text-xs text-coral-600">{detail.result.disclaimer}</p>}
      </article> : null)}
      </>}
    </section>
  )
}
