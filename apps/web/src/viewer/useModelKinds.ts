import { useEffect, useRef, useState } from 'react'
import type { JobKindItem, ViewerSource } from './types'

interface Catalog {
  items: JobKindItem[]
  refreshing: boolean
  warning?: string
}

const delays = [1000, 3000, 10000, 30000, 60000]

// Only the read-only model list is retried. Keep the last authorized list
// mounted for this slide while a transient gateway failure is being retried.
export function useModelKinds(source: ViewerSource | null, enabled: boolean) {
  const [catalog, setCatalog] = useState<Catalog>({ items: [], refreshing: false })
  const retry = useRef(() => {})

  useEffect(() => {
    setCatalog({ items: [], refreshing: false })
    if (!enabled || !source?.getKinds) return
    let stopped = false
    let pending: AbortController | null = null
    let timer = 0
    let failures = 0
    let blocked = false
    let items: JobKindItem[] = []

    async function refresh() {
      if (stopped || pending || !source?.getKinds) return
      window.clearTimeout(timer)
      const controller = new AbortController()
      pending = controller
      const timeout = window.setTimeout(() => controller.abort(), 15000)
      setCatalog(last => ({ ...last, refreshing: true }))
      try {
        const next = await source.getKinds(controller.signal)
        if (stopped) return
        failures = 0
        blocked = false
        items = next
        setCatalog({ items, refreshing: false })
      } catch (err) {
        if (stopped) return
        const status = (err as { status?: number } | null)?.status
        const transient = controller.signal.aborted || err instanceof TypeError ||
          status === 502 || status === 503 || status === 504
        if (!transient) {
          blocked = true
          items = []
          setCatalog({ items, refreshing: false, warning: status === 401 || status === 403
            ? '当前账号无法读取模型版本，请检查登录状态和项目权限。'
            : '模型版本读取失败，请重试。' })
          return
        }
        const delay = delays[Math.min(failures++, delays.length - 1)]
        setCatalog({ items, refreshing: false, warning: items.length
          ? '模型版本暂时无法更新，已保留上次列表，将自动重试。'
          : '模型版本暂时无法加载，将自动重试。' })
        timer = window.setTimeout(resume, delay)
      } finally {
        window.clearTimeout(timeout)
        pending = null
      }
    }

    function resume() {
      if (!document.hidden && !blocked) void refresh()
    }
    retry.current = () => { blocked = false; void refresh() }
    void refresh()
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      stopped = true
      retry.current = () => {}
      pending?.abort()
      window.clearTimeout(timer)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [source, enabled])

  return { ...catalog, retry: () => retry.current() }
}
