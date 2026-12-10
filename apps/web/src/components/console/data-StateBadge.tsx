/** 统一状态着色：queued 灰、running 松绿、succeeded 深绿、failed/canceled 珊瑚。 */
import { Badge } from '../ui'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface StateStyle {
  tone: 'neutral' | 'pine' | 'coral' | 'teal' | 'warn'
  className?: string
  label: string
}

const STATE_STYLE: Record<string, StateStyle> = {
  // 训练任务
  queued: { tone: 'neutral', label: '排队中' },
  running: { tone: 'pine', label: '运行中' },
  succeeded: { tone: 'pine', className: '!bg-pine-700 !text-white', label: '已完成' },
  failed: { tone: 'coral', label: '失败' },
  canceled: { tone: 'coral', label: '已取消' },
  // 推理服务
  healthy: { tone: 'pine', label: '健康' },
  starting: { tone: 'warn', label: '启动中' },
  stopped: { tone: 'neutral', label: '已停止' },
  error: { tone: 'coral', label: '异常' },
  // 切片与版本
  validating: { tone: 'warn', label: '校验中' },
  ready: { tone: 'pine', label: '就绪' },
  archived: { tone: 'neutral', label: '已归档' },
  deployed: { tone: 'pine', label: '已部署' },
  // 数据集
  active: { tone: 'pine', label: '可用' },
  draft: { tone: 'neutral', label: '草稿' },
}

export function stateLabel(state?: string | null): string {
  if (!state) return '—'
  return STATE_STYLE[state]?.label ?? state
}

export default function StateBadge({ state }: { state?: string | null }) {
  useI18n()
  if (!state) return <Badge tone="neutral">—</Badge>
  const style = STATE_STYLE[state]
  if (!style) return <Badge tone="neutral">{t(state)}</Badge>
  return (
    <Badge tone={style.tone} className={style.className}>
      {t(style.label)}
    </Badge>
  )
}
