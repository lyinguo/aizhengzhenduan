/** 模型切换页签：5 个 showcase 模型；切换时保持当前视野不变（只替换叠加层）。 */
import type { ShowcaseModel } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface ModelTabsProps {
  models: ShowcaseModel[]
  activeKey: string
  availableKinds: string[]
  onSelect: (key: string) => void
}

export default function ModelTabs({ models, activeKey, availableKinds, onSelect }: ModelTabsProps) {
  useI18n()
  return (
    <div
      role="tablist"
      aria-label={t("模型结果切换")}
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-white/10 bg-canvas px-2 py-1.5"
    >
      {t(models.map((model) => {
        const active = model.key === activeKey
        const available = availableKinds.includes(model.kind)
        return (
          <button
            key={model.key}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onSelect(model.key)}
            className={`group flex shrink-0 flex-col items-start gap-0.5 rounded-xl border px-3 py-1.5 text-left transition-colors ${
              active
                ? 'border-coral-500/70 bg-coral-500/15 text-sand-50'
                : 'border-transparent text-sand-300 hover:bg-white/5 hover:text-sand-100'
            }`}
          >
            <span className="flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  available ? (active ? 'bg-coral-500' : 'bg-teal') : 'bg-white/20'
                }`}
                aria-hidden="true"
              />
              <span className="text-xs font-medium">{t(model.title)}</span>
            </span>
            <span className="font-mono text-[10px] uppercase tracking-wider text-sand-400">
              {t(model.badge || model.kind)}
              {t(available ? '' : ' · 无结果')}
            </span>
          </button>
        )
      }))}
    </div>
  )
}
