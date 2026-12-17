/**
 * 统一 API 客户端：Bearer 令牌、错误模型、查询参数与文件上传。
 * 后端错误格式：{"error": {"code", "message", "request_id", "details"}}
 */

import { consoleCache, clearPageCaches, jsonSize, portalCache, resultCache, trainingCache } from './pageCache'

export const API_BASE: string = (import.meta.env.VITE_API_BASE as string) || '/api/v1'

const TOKEN_KEY = 'lamina_token'
const USER_KEY = 'lamina_user'

export interface ApiErrorPayload {
  code: string
  message: string
  request_id?: string
  details?: Record<string, unknown>
}

export class ApiError extends Error {
  code: string
  status: number
  details: Record<string, unknown>
  requestId?: string

  constructor(status: number, payload: ApiErrorPayload) {
    super(payload.message || '请求失败')
    this.name = 'ApiError'
    this.status = status
    this.code = payload.code || 'HTTP_ERROR'
    this.details = payload.details || {}
    this.requestId = payload.request_id
  }
}

export const tokenStore = {
  get(): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY)
    } catch {
      return null
    }
  },
  set(token: string): void {
    localStorage.setItem(TOKEN_KEY, token)
    window.dispatchEvent(new Event('lamina-auth-changed'))
  },
  clear(): void {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(USER_KEY)
    window.dispatchEvent(new Event('lamina-auth-changed'))
  },
}

export interface AuthUser {
  id: string
  username: string
  email?: string | null
  full_name?: string | null
  is_superuser: boolean
  is_active?: boolean
}

export const userStore = {
  get(): AuthUser | null {
    try {
      const raw = localStorage.getItem(USER_KEY)
      return raw ? (JSON.parse(raw) as AuthUser) : null
    } catch {
      return null
    }
  },
  set(user: AuthUser): void {
    localStorage.setItem(USER_KEY, JSON.stringify(user))
  },
}

export type QueryValue = string | number | boolean | null | undefined

export function buildQuery(params?: Record<string, QueryValue>): string {
  if (!params) return ''
  const search = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return
    search.append(key, String(value))
  })
  const text = search.toString()
  return text ? `?${text}` : ''
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  query?: Record<string, QueryValue>
  raw?: boolean
  // Disable when the caller already schedules its own retries.
  retryRead?: boolean
}

const retryDelays = [450, 1400]

function waitForRetry(delay: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const cancel = () => {
      window.clearTimeout(timer)
      reject(signal?.reason)
    }
    // Stagger the independent reads that populate a single screen.
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, delay + Math.floor(Math.random() * 250))
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

function connectionError(status: number, read: boolean): ApiError {
  const reason = status ? `服务暂时不可用（HTTP ${status}）` : '连接服务失败'
  return new ApiError(status, {
    code: status ? 'HTTP_ERROR' : 'NETWORK_ERROR',
    message: reason + (read ? '，请稍后重试。' : '，请先核对操作结果，避免重复提交。'),
  })
}

export async function apiFetch<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, query, raw, headers, retryRead = true, ...rest } = options
  const key = path + buildQuery(query)
  const url = API_BASE + key
  const generation = consoleCache?.epoch
  const immutable = resultCache?.epoch
  const isRawBody =
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof URLSearchParams ||
    typeof body === 'string'
  const token = path === '/auth/login' ? null : tokenStore.get()
  const init: RequestInit = {
    ...rest,
    headers: {
      ...(body !== undefined && !isRawBody ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
  }
  if (body !== undefined) {
    init.body = isRawBody ? (body as BodyInit) : JSON.stringify(body)
  }
  const read = (init.method || 'GET').toUpperCase() === 'GET'
  // Only statistics of explicit, completed jobs are immutable. Include the
  // complete selection (project, slide, job ids and ROI geometry) in the key.
  const stats = token && init.method === 'POST' && /^\/projects\/[^/]+\/slides\/[^/]+\/statistics$/.test(path)
    && (body as {job_ids?:string[]})?.job_ids?.length ? key + JSON.stringify(body) : ''
  if (stats) {
    init.signal?.throwIfAborted()
    const saved = resultCache?.peek<T>(stats)
    if (saved !== undefined) return saved
  }
  const safeToRetry = read && body === undefined && !raw && retryRead
  const showRetry = read || path === '/auth/login'
  let response: Response
  for (let attempt = 0; ; attempt++) {
    const canRetry = safeToRetry && attempt < retryDelays.length
    if (attempt) {
      await waitForRetry(retryDelays[attempt - 1], init.signal)
      init.signal?.throwIfAborted()
      if (tokenStore.get() !== token) throw new DOMException('登录状态已改变', 'AbortError')
    }
    try {
      response = await fetch(url, init)
    } catch (err) {
      // Caller-managed reads need the original network exception.
      if (!(err instanceof TypeError) || init.signal?.aborted || !retryRead) throw err
      if (canRetry) continue
      throw connectionError(0, showRetry)
    }
    if (response.ok) break
    if (response.status === 401 && token && tokenStore.get() === token) {
      tokenStore.clear()
    }
    if (response.status === 403) clearPageCaches()
    let payload: ApiErrorPayload | undefined
    try {
      const data = await response.json()
      if (data?.error?.message) payload = data.error as ApiErrorPayload
    } catch {
      init.signal?.throwIfAborted()
    }
    // Keep application errors, including a model-specific 503, intact.
    if (payload) throw new ApiError(response.status, payload)
    if ([502, 503, 504].includes(response.status)) {
      if (canRetry) continue
      throw connectionError(response.status, showRetry)
    }
    throw new ApiError(response.status, { code: 'HTTP_ERROR', message: response.statusText })
  }
  // Snapshots speed up a return visit. A fresh authorized GET still runs.
  if (!read && !path.endsWith('/statistics') && path !== '/translations') consoleCache?.clear()
  if (raw) return response as unknown as T
  if (response.status === 204) return undefined as T
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    const data = await response.json()
    if (stats && data?.items?.length && tokenStore.get() === token && !init.signal?.aborted && immutable === resultCache?.epoch)
      resultCache?.remember(stats,data,jsonSize(data))
    if (read && token && generation === consoleCache?.epoch && token === tokenStore.get() &&
        (listPaths.has(key) || key.startsWith('/notifications/tasks?') ||
         /^\/projects\/[^/]+\/slides\?/.test(key))) {
      consoleCache?.remember(key, data, jsonSize(data))
    }
    return data as T
  }
  return (await response.text()) as unknown as T
}

const listPaths = new Set(['/admin/portal','/admin/users','/projects','/lifecycle/datasets?compact=true',
  '/lifecycle/categories','/lifecycle/model-cards','/lifecycle/releases',
  '/lifecycle/version-history?compact=true','/lifecycle/evaluations?compact=true'])

function removedResult(id: string) {
  clearPageCaches()
  window.dispatchEvent(new CustomEvent('lamina-result-removed', { detail: id }))
  window.dispatchEvent(new Event('lamina-tasks-changed'))
}

const resultChanges = typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function'
  ? new window.BroadcastChannel('lamina-result-removal') : null
if (resultChanges) resultChanges.onmessage = event => {
  if (typeof event.data === 'string') removedResult(event.data)
}

export const api = {
  async removeResult(project: string, id: string) {
    const path = '/projects/' + encodeURIComponent(project) + '/jobs/' + encodeURIComponent(id) + '/result'
    const result = await apiFetch<{bytes:number; already_deleted:boolean}>(path, { method: 'DELETE' })
    removedResult(id)
    resultChanges?.postMessage(id)
    return result
  },
  recent: <T = any,>(path: string, query?: Record<string, QueryValue>) =>
    consoleCache?.peek<T>(path + buildQuery(query)),
  trainingSnapshot: (path: string) => trainingCache.peek<any>(path),
  trainingRead: <T = any,>(path: string, refresh = true) =>
    trainingCache.load<T>(path, () => apiFetch<T>(path), jsonSize, refresh),
  invalidateTraining: () => { trainingCache.clear(); consoleCache?.clear() },
  snapshot: <T,>(path: '/portal' | '/portal/model-cards') => portalCache.peek<T>(path),
  get: <T = unknown>(path: string, query?: Record<string, QueryValue>) => {
    const load = () => apiFetch<T>(path, { method: 'GET', query })
    // Coalesce the header, home and viewer reads. Revalidate each new visit.
    if (!query && (path === '/portal' || path === '/portal/model-cards')) {
      return portalCache.load(path, load, jsonSize, true)
    }
    return load()
  },
  // Only immutable artifacts of completed jobs listed by a fresh, authorized request.
  artifact: <T,>(path: string) => resultCache.load(path, () => apiFetch<T>(path), jsonSize),
  post: <T = unknown>(path: string, body?: unknown, query?: Record<string, QueryValue>) =>
    apiFetch<T>(path, { method: 'POST', body, query }),
  patch: <T = unknown>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'PATCH', body }),
  put: <T = unknown>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'PUT', body }),
  del: <T = unknown>(path: string) => apiFetch<T>(path, { method: 'DELETE' }),
  /** 上传二进制分片（用于断点续传） */
  putBinary: <T = unknown>(path: string, data: Blob | ArrayBuffer, extraHeaders?: Record<string, string>) =>
    apiFetch<T>(path, {
      method: 'PUT',
      body: data as BodyInit,
      headers: { 'Content-Type': 'application/octet-stream', ...(extraHeaders || {}) },
    }),
}

/** 给图片/瓦片 URL 附加访问令牌（浏览器无法为 <img> 设置请求头） */
export function withToken(url: string): string {
  const token = tokenStore.get()
  if (!token) return url
  return url.includes('?') ? `${url}&access_token=${encodeURIComponent(token)}` : `${url}?access_token=${encodeURIComponent(token)}`
}

/** 拼接完整 API URL（用于瓦片、导出等直接访问的地址） */
export function apiUrl(path: string, query?: Record<string, QueryValue>): string {
  return `${API_BASE}${path}${buildQuery(query)}`
}

export async function login(username: string, password: string): Promise<AuthUser> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 15000)
  try {
    const data = await apiFetch<{ access_token: string; user: AuthUser }>('/auth/login', {
      method: 'POST', body: { username, password }, signal: controller.signal,
    })
    if (controller.signal.aborted) throw new Error()
    userStore.set(data.user)
    tokenStore.set(data.access_token)
    return data.user
  } catch (err) {
    if (controller.signal.aborted) throw new Error('登录超时，请稍后重试。')
    throw err
  } finally {
    window.clearTimeout(timeout)
  }
}

export async function logout(): Promise<void> {
  const token = tokenStore.get()
  if (!token) return
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 8000)
  try {
    await apiFetch('/auth/logout', { method: 'POST', signal: controller.signal })
  } finally {
    window.clearTimeout(timer)
    if (tokenStore.get() === token) tokenStore.clear()
  }
}
