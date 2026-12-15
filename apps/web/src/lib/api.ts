/**
 * 统一 API 客户端：Bearer 令牌、错误模型、查询参数与文件上传。
 * 后端错误格式：{"error": {"code", "message", "request_id", "details"}}
 */

import { clearPageCaches, jsonSize, portalCache, resultCache, trainingCache } from './pageCache'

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
}

export async function apiFetch<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, query, raw, headers, ...rest } = options
  const url = `${API_BASE}${path}${buildQuery(query)}`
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
  const response = await fetch(url, init)
  if (response.status === 401 && token && tokenStore.get() === token) {
    tokenStore.clear()
  }
  if (response.status === 403) clearPageCaches()
  if (!response.ok) {
    let payload: ApiErrorPayload = { code: 'HTTP_ERROR', message: response.statusText }
    try {
      const data = await response.json()
      if (data?.error) payload = data.error as ApiErrorPayload
    } catch {
      /* 忽略非 JSON 响应 */
    }
    throw new ApiError(response.status, payload)
  }
  if (raw) return response as unknown as T
  if (response.status === 204) return undefined as T
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) return (await response.json()) as T
  return (await response.text()) as unknown as T
}

export const api = {
  trainingSnapshot: (path: string) => trainingCache.peek<any>(path),
  trainingRead: <T = any,>(path: string, refresh = true) =>
    trainingCache.load<T>(path, () => apiFetch<T>(path), jsonSize, refresh),
  invalidateTraining: () => trainingCache.clear(),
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
