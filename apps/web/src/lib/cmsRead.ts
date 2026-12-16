import { ApiError, apiFetch } from './api'
import type { PortalPayload } from '../components/console/types'

// Only the idempotent CMS read is retried. A failed write may already have committed.
export async function readCms(signal: AbortSignal, onRetry: () => void): Promise<PortalPayload> {
  const delays = [600, 1600]
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    const request = new AbortController()
    const cancel = () => request.abort()
    signal.addEventListener('abort', cancel, { once: true })
    const timer = window.setTimeout(cancel, 12000)
    try {
      const data = await apiFetch<PortalPayload>('/admin/portal', {
        method: 'GET', cache: 'no-store', signal: request.signal, retryRead: false,
      })
      if (!data?.raw?.settings) throw new Error('门户数据不完整，请刷新重试。')
      return data
    } catch (error) {
      signal.throwIfAborted()
      const status = error instanceof ApiError ? error.status : 0
      if (![502, 503, 504].includes(status) && !(error instanceof TypeError) && !request.signal.aborted) {
        throw error
      }
      if (attempt >= delays.length) {
        throw new Error(status ? '门户内容暂时无法读取，请重试。' + ' (HTTP ' + status + ')' : '连接门户服务超时或中断，请重试。')
      }
    } finally {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    onRetry()
    await new Promise<void>(resolve => window.setTimeout(resolve, delays[attempt]))
  }
}
