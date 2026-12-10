/** 管理后台通用工具：错误文案、时间/数值格式化、带令牌的下载。 */
import { ApiError, apiFetch } from '../../lib/api'

export function errorMessage(error: unknown, fallback = '请求失败'): string {
  if (error instanceof ApiError) return error.message || fallback
  if (error instanceof Error) return error.message || fallback
  if (typeof error === 'string' && error) return error
  return fallback
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.code === 'FORBIDDEN')
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDateTime(value?: string | null, withSeconds = false): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
  return withSeconds ? `${base}:${pad(date.getSeconds())}` : base
}

export function formatDuration(seconds?: number | null): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return '—'
  if (seconds < 1) return `${seconds.toFixed(2)} 秒`
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分 ${rest} 秒`
}

export function formatBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

export function formatCount(value?: number | null): string {
  if (typeof value !== 'number' || Number.isNaN(value)) return '—'
  return value.toLocaleString('zh-CN')
}

export function formatMetric(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return value.toLocaleString('zh-CN')
    return String(Number(value.toFixed(4)))
  }
  if (typeof value === 'boolean') return value ? '是' : '否'
  return String(value)
}

export function shortId(id?: string | null, length = 8): string {
  if (!id) return '—'
  return id.slice(0, length)
}

/** 任务耗时：进行中按当前时间计算，结束后按起止时间计算。 */
export function jobElapsed(job: {
  state: string
  created_at: string | null
  started_at: string | null
  finished_at: string | null
}): string {
  const start = job.started_at || job.created_at
  if (!start) return '—'
  const startTime = new Date(start).getTime()
  if (Number.isNaN(startTime)) return '—'
  const endTime = job.finished_at ? new Date(job.finished_at).getTime() : Date.now()
  if (Number.isNaN(endTime)) return '—'
  const seconds = Math.max(0, (endTime - startTime) / 1000)
  const suffix = job.finished_at ? '' : '（进行中）'
  return `${formatDuration(seconds)}${suffix}`
}

/** 携带 Bearer 令牌下载二进制产物，并触发浏览器保存。 */
export async function downloadWithAuth(path: string, fallbackName: string): Promise<void> {
  const response = await apiFetch<Response>(path, { method: 'GET', raw: true })
  const blob = await response.blob()
  const disposition = response.headers.get('Content-Disposition') || ''
  const match = /filename="?([^";]+)"?/i.exec(disposition)
  const name = match?.[1] || fallbackName
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}
