/**
 * 视口状态的模块级订阅：画布负责写入，工具条等轻量组件按需订阅，
 * 避免把高频视口变化提升到页面级 state。
 */
import { useSyncExternalStore } from 'react'
import type { ViewportInfo } from './types'

let current: ViewportInfo | null = null
const listeners = new Set<() => void>()

export const viewportStore = {
  get(): ViewportInfo | null {
    return current
  },
  set(info: ViewportInfo | null): void {
    current = info
    listeners.forEach((listener) => listener())
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

export function useViewportInfo(): ViewportInfo | null {
  return useSyncExternalStore(viewportStore.subscribe, viewportStore.get, viewportStore.get)
}
