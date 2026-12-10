/** 数据与模型页面共用的格式化工具：字节、时间、数值、ID。 */

/** 后端时间戳为 naive UTC（无时区后缀），统一补 Z 后再按本地时区展示。 */
export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—'
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

export function formatBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[index]}`
}

export function formatMetric(value?: number | null, digits = 4): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return value.toFixed(digits)
}

export function formatPercent(value?: number | null, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return `${(value * 100).toFixed(digits)}%`
}

export function shortId(id?: string | null, length = 8): string {
  if (!id) return '—'
  return id.length > length ? `${id.slice(0, length)}…` : id
}

export function formatPixels(width?: number | null, height?: number | null): string {
  if (!width && !height) return '—'
  return `${width ?? '—'} × ${height ?? '—'}`
}

/** 把后端返回的错误统一转成可读文案。 */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error ?? '未知错误')
}
