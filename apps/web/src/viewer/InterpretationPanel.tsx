/** AI 辅助解读：findings / observations / suggestions / limitations 与免责声明。 */
import { Sparkles } from 'lucide-react'
import { Button, ErrorNotice, Spinner } from '../components/ui'
import { formatDateTime } from './format'
import type { Interpretation } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface InterpretationPanelProps {
  data: Interpretation | null
  loading: boolean
  error: unknown
  scopeLabel: string
  onInterpret: () => void
}

function BulletList({ title, items, tone }: { title: string; items: string[]; tone: 'pine' | 'coral' | 'neutral' }) {
  useI18n()
  if (!items.length) return null
  const dot = tone === 'pine' ? 'bg-pine-500' : tone === 'coral' ? 'bg-coral-500' : 'bg-ink-300'
  return (
    <div>
      <p className="lamina-label">{t(title)}</p>
      <ul className="space-y-1.5">
        {t(items.map((item, index) => (
          <li key={index} className="flex gap-2 text-xs leading-relaxed text-ink-500">
            <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
            <span>{t(item)}</span>
          </li>
        )))}
      </ul>
    </div>
  )
}

export default function InterpretationPanel({
  data,
  loading,
  error,
  scopeLabel,
  onInterpret,
}: InterpretationPanelProps) {
  useI18n()
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sand-300/70 bg-sand-100/70 p-3">
        <p className="text-xs leading-relaxed text-ink-500">
          {t("解读范围：")}<span className="font-medium text-ink">{t(scopeLabel)}</span>
        </p>
        <Button
          size="sm"
          variant="primary"
          className="mt-2 w-full"
          onClick={onInterpret}
          loading={loading}
          icon={<Sparkles className="h-3.5 w-3.5" />}
          aria-label={t("生成 AI 辅助解读")}
        >
          {t(data ? '重新生成解读' : '生成 AI 辅助解读')}
        </Button>
      </div>

      {t(loading ? <Spinner label={t("正在生成解读…")} /> : null)}
      {t(error ? <ErrorNotice error={error} onRetry={onInterpret} /> : null)}

      {t(data && !loading ? (
        <div className="space-y-4">
          <div>
            <p className="text-sm font-semibold text-ink">{t(data.title)}</p>
            <p className="mt-0.5 font-mono text-[11px] text-ink-400">
              {t(data.engine)} · {t(formatDateTime(data.generated_at))}
            </p>
          </div>

          {t(data.findings.length ? (
            <div className="space-y-2">
              <p className="lamina-label">{t("关键指标")}</p>
              {t(data.findings.map((finding, index) => (
                <div key={index} className="rounded-xl border border-sand-300/70 bg-white px-3 py-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs text-ink-500">{t(finding.label)}</span>
                    <span className="font-mono text-sm font-semibold tabular-nums text-pine-700">
                      {t(finding.value)}
                    </span>
                  </div>
                  {t(finding.detail ? (
                    <p className="mt-1 text-[11px] leading-relaxed text-ink-400">{t(finding.detail)}</p>
                  ) : null)}
                </div>
              )))}
            </div>
          ) : null)}

          <BulletList title={t("观察")} items={data.observations} tone="pine" />
          <BulletList title={t("建议")} items={data.suggestions} tone="neutral" />
          <BulletList title={t("局限")} items={data.limitations} tone="coral" />

          <p className="rounded-xl border border-coral-500/30 bg-coral-100/60 px-3 py-2 text-[11px] leading-relaxed text-coral-600">
            {t(data.disclaimer)}
          </p>
        </div>
      ) : null)}

      {t(!data && !loading && !error ? (
        <p className="text-xs leading-relaxed text-ink-400">
          {t("点击上方按钮，基于当前切片已发布的结果生成结构化科研辅助解读。")}</p>
      ) : null)}
    </div>
  )
}
