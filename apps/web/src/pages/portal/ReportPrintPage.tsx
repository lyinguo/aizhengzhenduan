import { useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../../lib/api'
import { t, useI18n } from '../../lib/i18n'
import { Button, ErrorNotice } from '../../components/ui'
import { loadReportLanguage } from '../../viewer/reportLoading'
import { printReportFrame } from '../../viewer/reportPrint'

export default function ReportPrintPage() {
  useI18n()
  const { reportId } = useParams()
  const [params] = useSearchParams()
  const language = ['zh', 'en'].includes(params.get('language') || '') ? params.get('language')! : undefined
  const [html, setHtml] = useState('')
  const [fallback, setFallback] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const autoPrinted = useRef(false)
  const print = () => { try { printReportFrame(frame.current) } catch (err) { setError(err) } }
  useEffect(() => {
    let cancelled = false
    setHtml(''); setFallback(false); setError(null); autoPrinted.current = false
    void loadReportLanguage(async target => {
      const response = await apiFetch<Response>(`/reports/${reportId}/export`, {query: {format: 'html', language: target}, raw: true})
      return response.text()
    }, language).then(result => {
      if (!cancelled) { setHtml(result.data); setFallback(result.originalFallback) }
    }).catch(err => { if (!cancelled) setError(err) })
    return () => { cancelled = true }
  }, [reportId, language])
  return <main className="h-screen bg-sand-100 p-4 flex flex-col gap-3">
    <div className="flex flex-wrap items-center gap-4">
      <h1 className="text-lg font-semibold">{t('打印报告')}</h1>
      <Button disabled={!html} onClick={print}>{t('打印 / 保存为PDF')}</Button>
      <span className="text-xs text-ink-500">{reportId}</span>
    </div>
    {fallback ? <p role="status" className="text-xs text-coral-600">{t('语言版本暂不可用，已显示已保存原文；可重试当前语言。')}</p> : null}
    {error ? <ErrorNotice error={error} /> : null}
    {!html && !error ? <p role="status">{t('正在准备打印报告…')}</p> : null}
    {html ? <iframe title={t('报告打印内容')} className="w-full flex-1 min-h-0 border bg-white" ref={frame} srcDoc={html} sandbox="allow-same-origin allow-modals"
      onLoad={() => { if (!autoPrinted.current) { autoPrinted.current = true; print() } }} /> : null}
  </main>
}
