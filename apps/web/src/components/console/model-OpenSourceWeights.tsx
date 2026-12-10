/** 开源权重：可用性状态、后台下载与轮询刷新。 */
import { useCallback, useEffect, useState } from 'react'
import { Download, ExternalLink, RefreshCw } from 'lucide-react'
import { api } from '../../lib/api'
import { Badge, Button, Card, ErrorNotice, Spinner, pushToast } from '../ui'
import { errorText } from './data-format'
import type { OpenSourceEntry } from './model-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const DOWNLOAD_TARGETS: { key: 'sam' | 'phikon'; label: string }[] = [
  { key: 'sam', label: '下载 SAM' },
  { key: 'phikon', label: '下载 Phikon' },
]

export default function OpenSourceWeights({ isAdmin }: { isAdmin: boolean }) {
  useI18n()
  const [status, setStatus] = useState<Record<string, OpenSourceEntry> | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [starting, setStarting] = useState<string | null>(null)
  const [polling, setPolling] = useState(false)

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true)
      setError(null)
    }
    try {
      const res = await api.get<Record<string, OpenSourceEntry>>('/models/open-source/status')
      setStatus(res)
      return res
    } catch (err) {
      if (!silent) setError(err)
      return null
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 下载为后台任务，启动后轮询可用性
  useEffect(() => {
    if (!polling) return
    let attempts = 0
    const timer = window.setInterval(() => {
      attempts += 1
      void load(true).then((res) => {
        if (!res) return
        const pending = Object.values(res).some((entry) => !entry.available)
        if (!pending) {
          setPolling(false)
          pushToast('开源权重已下载完成', 'success')
        } else if (attempts >= 120) {
          setPolling(false)
          pushToast('权重仍在下载，可稍后刷新查看', 'info')
        }
      })
    }, 3000)
    return () => window.clearInterval(timer)
  }, [polling, load])

  const download = async (target: 'sam' | 'phikon' | 'all') => {
    setStarting(target)
    try {
      await api.post('/models/open-source/download', { target })
      pushToast('下载任务已在后台启动', 'success')
      setPolling(true)
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setStarting(null)
    }
  }

  const entries = Object.entries(status ?? {})

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t("开源权重")}</h2>
          <p className="mt-1 text-sm text-ink-500">
            {t("SAM、Phikon 与 torchvision 预训练权重的本地可用性。")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void load()}
          >
            {t("刷新")}</Button>
          {t(isAdmin ? (
            <>
              {t(DOWNLOAD_TARGETS.map((target) => (
                <Button
                  key={target.key}
                  size="sm"
                  variant="secondary"
                  icon={<Download className="h-3.5 w-3.5" />}
                  loading={starting === target.key}
                  onClick={() => download(target.key)}
                >
                  {t(target.label)}
                </Button>
              )))}
              <Button
                size="sm"
                icon={<Download className="h-3.5 w-3.5" />}
                loading={starting === 'all'}
                onClick={() => download('all')}
              >
                {t("下载全部")}</Button>
            </>
          ) : null)}
        </div>
      </div>

      {t(polling ? (
        <p className="text-xs text-ink-400">{t("正在后台下载权重，每 3 秒刷新可用性…")}</p>
      ) : null)}

      {t(loading && !status ? (
        <Spinner label={t("正在加载权重状态…")} />
      ) : error ? (
        <ErrorNotice error={error} onRetry={() => void load()} />
      ) : entries.length === 0 ? (
        <p className="text-xs text-ink-400">{t("暂无权重信息。")}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-3">
          {t(entries.map(([key, entry]) => (
            <div
              key={key}
              className="space-y-2 rounded-xl border border-sand-300/70 bg-white/80 p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{t(entry.name)}</p>
                  <p className="font-mono text-[11px] text-ink-400">{t(key)}</p>
                </div>
                {t(entry.available ? (
                  <Badge tone="pine">{t("可用")}</Badge>
                ) : (
                  <Badge tone="coral">{t("缺失")}</Badge>
                ))}
              </div>
              <p className="text-xs text-ink-500">{t("许可证：")}{t(entry.license || '—')}</p>
              {t(entry.size_mb ? (
                <p className="font-mono text-xs tabular-nums text-ink-500">
                  {t(entry.size_mb)} MB
                </p>
              ) : null)}
              {t(entry.path ? (
                <p className="truncate font-mono text-[11px] text-ink-300" title={t(entry.path)}>
                  {t(entry.path)}
                </p>
              ) : null)}
              {t(entry.source ? (
                <a
                  href={entry.source}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-pine-700 hover:underline"
                >
                  {t("来源")}<ExternalLink className="h-3 w-3" />
                </a>
              ) : null)}
            </div>
          )))}
        </div>
      ))}
    </Card>
  )
}
