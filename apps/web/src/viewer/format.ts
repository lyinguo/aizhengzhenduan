/** 查看器内的数值与物理量格式化。 */

export function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return Math.round(value).toLocaleString('zh-CN')
}

/** Real large WSI overview scales must not round down to a misleading 0.00×. */
export function formatMagnification(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value < .1 ? value.toPrecision(2) : value.toFixed(value < 1 ? 2 : 1)
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(digits)}%`
}

/** 比例值（0–1）直接给百分比数字 */
export function formatPercentValue(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${value.toFixed(digits)}%`
}

export function formatMicrons(um: number): string {
  if (!Number.isFinite(um)) return '—'
  if (um >= 1000) {
    const mm = um / 1000
    return `${Number.isInteger(mm) ? mm : mm.toFixed(mm < 10 ? 2 : 1)} mm`
  }
  return `${Number.isInteger(um) ? um : um.toFixed(um < 10 ? 1 : 0)} µm`
}

export function formatAreaMm2(areaPx: number, mpp: number | null): string {
  if (!Number.isFinite(areaPx)) return '—'
  if (!mpp) return `${formatInt(areaPx)} px²`
  const mm2 = (areaPx * mpp * mpp) / 1e6
  return `${mm2 >= 10 ? mm2.toFixed(1) : mm2.toFixed(3)} mm²`
}

/** 取不超过 raw 的「整数感」长度（1/2/5 × 10^n）。 */
export function pickNiceLength(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)))
  const candidates = [1, 2, 5, 10].map((factor) => factor * magnitude)
  let best = candidates[0]
  for (const candidate of candidates) {
    if (candidate <= raw) best = candidate
  }
  return best
}

export function deviceLabel(device: Record<string, unknown> | null | undefined): string {
  if (!device) return '未知设备'
  const type = typeof device.type === 'string' ? device.type : 'cpu'
  const name = typeof device.name === 'string' ? device.name : ''
  if (device.backend === 'rocm') return 'GPU · AMD ROCm'
  if (type === 'cuda') return name ? `CUDA · ${name}` : 'CUDA'
  return 'CPU'
}

/** The selected saved result identifies its model; the menu describes a capability. */
export function savedModelLabel(summary: Record<string, any> | null | undefined, fallback = '—'): string {
  const model = summary?.model
  if (typeof model === 'string' && model.trim()) return model
  if (model && typeof model === 'object' && typeof model.name === 'string') return model.name
  return fallback
}

export function modelDisplayName(summary: Record<string, any> | null | undefined, fallback: string,
  translate: (text: string) => string): string {
  const saved = savedModelLabel(summary, '')
  if (!saved) return translate(fallback)
  return /[\u3400-\u9fff]/.test(saved) ? translate(saved) : saved
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', { hour12: false })
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
