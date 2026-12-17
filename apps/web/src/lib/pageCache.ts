/** Bounded, tab-local cache. No patient data or signed URLs go into persistent storage. */
class MemoryCache {
  private entries = new Map<string, { value: unknown; expires: number; size: number }>()
  private pending = new Map<string, Promise<unknown>>()
  private used = 0

  constructor(private limit: number, private ttl: number, private budget: number) {}

  epoch = 0

  clear() {
    this.epoch++
    this.entries.clear()
    this.pending.clear()
    this.used = 0
  }

  private remove(key: string) {
    const old = this.entries.get(key)
    if (old) this.used -= old.size
    this.entries.delete(key)
  }

  peek<T>(key: string): T | undefined {
    const entry = this.entries.get(key)
    if (!entry) return
    if (entry.expires <= Date.now()) {
      this.remove(key)
      return
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value as T
  }

  remember(key: string, value: unknown, size: number) {
    this.remove(key)
    if (size > 0 && size <= this.budget) {
      this.entries.set(key, { value, expires: Date.now() + this.ttl, size })
      this.used += size
      while (this.entries.size > this.limit || this.used > this.budget) {
        this.remove(this.entries.keys().next().value!)
      }
    }
  }

  load<T>(key: string, fetchValue: () => Promise<T>, sizeOf: (value: T) => number, refresh = false): Promise<T> {
    const hit = refresh ? undefined : this.peek<T>(key)
    if (hit !== undefined) return Promise.resolve(hit)
    const running = this.pending.get(key)
    if (running) return running as Promise<T>
    const request = fetchValue().then(value => {
      // Logout, account change or invalidation can happen during a download.
      if (this.pending.get(key) !== request) return value
      this.remember(key, value, sizeOf(value))
      return value
    }).catch(error => {
      if (this.pending.get(key) === request) this.remove(key)
      throw error
    }).finally(() => {
      if (this.pending.get(key) === request) this.pending.delete(key)
    })
    this.pending.set(key, request)
    return request
  }
}

const MiB = 1024 * 1024
export const consoleCache = new MemoryCache(32, 30_000, 4 * MiB)
export const portalCache = new MemoryCache(2, 60_000, 4 * MiB)
export const trainingCache = new MemoryCache(8, 60_000, 2 * MiB)
export const resultCache = new MemoryCache(36, 300_000, 12 * MiB)
export const tileCache = new MemoryCache(384, 300_000, 64 * MiB)
export const thumbnailCache = new MemoryCache(48, 300_000, 6 * MiB)
export const jsonSize = (data: unknown) => JSON.stringify(data)?.length * 2 || 0

export function clearPageCaches() {
  for (const cache of [consoleCache, portalCache, resultCache, tileCache, thumbnailCache, trainingCache]) cache.clear()
}

if (typeof window !== 'undefined') {
  window.addEventListener('lamina-auth-changed', clearPageCaches)
  window.addEventListener('storage', event => {
    if (!event.key || event.key === 'lamina_token') clearPageCaches()
  })
  window.addEventListener('pagehide', clearPageCaches)
}
