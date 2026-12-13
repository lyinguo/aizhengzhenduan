/** 开源权重：本地文件可用性。 */
import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { api } from '../../lib/api'
import { Badge, Button, Card, ErrorNotice, Spinner } from '../ui'
import type { OpenSourceEntry } from './model-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


export default function OpenSourceWeights() {
  useI18n()
  const [status, setStatus] = useState<Record<string, OpenSourceEntry> | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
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
        </div>
      </div>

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
