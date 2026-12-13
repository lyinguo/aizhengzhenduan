import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { LogOut, UserRound } from 'lucide-react'
import { apiFetch, ApiError, logout, tokenStore, userStore, type AuthUser } from '../lib/api'
import { t } from '../lib/i18n'
import LoginPage from '../pages/console/LoginPage'
import { ErrorNotice, Spinner, pushToast } from './ui'

const Identity = createContext<AuthUser | null>(null)

function subscribe(onChange: () => void) {
  window.addEventListener('lamina-auth-changed', onChange)
  window.addEventListener('storage', onChange)
  window.addEventListener('pageshow', onChange)
  return () => {
    window.removeEventListener('lamina-auth-changed', onChange)
    window.removeEventListener('storage', onChange)
    window.removeEventListener('pageshow', onChange)
  }
}

export function useIdentity() {
  const user = useContext(Identity)
  if (!user) throw new Error('Missing verified session')
  return user
}

export function SignOut() {
  const [busy, setBusy] = useState(false)
  const leave = async () => {
    if (busy) return
    setBusy(true)
    try {
      await logout()
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        pushToast(t('已在本机退出，服务器未确认会话失效。'), 'error')
      }
    } finally {
      setBusy(false)
    }
  }
  return <button type="button" disabled={busy} onClick={leave} aria-label={t('退出登录')}
    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-2 text-sm text-ink-500 hover:bg-pine-50 hover:text-pine-700 disabled:opacity-50">
    <LogOut className="h-4 w-4" /><span className="hidden sm:inline">{t('退出登录')}</span>
  </button>
}

export function AccountControls() {
  const user = useIdentity()
  return <div className="flex min-w-0 items-center gap-1 text-sm">
    <span className="flex min-w-0 items-center gap-1.5" title={user.username}>
      <UserRound className="hidden h-4 w-4 text-pine-600 sm:block" />
      <span className="sr-only">{t('已登录')}</span>
      <span className="max-w-32 truncate">{user.username}</span>
    </span>
    <SignOut />
  </div>
}

function VerifiedSession({ token, children }: { token: string; children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const { pathname } = useLocation()

  useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    let current = true
    apiFetch<{user: AuthUser}>('/auth/me', { signal: controller.signal })
      .then(data => {
        if (!current || tokenStore.get() !== token) return
        userStore.set(data.user)
        setUser(data.user)
      })
      .catch(err => {
        if (current && tokenStore.get() === token) setError(err)
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      current = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [attempt, token])

  if (!user) return <main className="grid min-h-screen place-items-center bg-sand-100 p-4">
    {error ? <div className="space-y-3">
      <ErrorNotice error={error} onRetry={() => { setError(null); setAttempt(value => value + 1) }} />
      <SignOut />
    </div> : <Spinner label={t('正在验证登录状态…')} />}
  </main>
  if (pathname === '/login' || pathname === '/console/login') return <Navigate to="/" replace />
  return <Identity.Provider value={user}>{children}</Identity.Provider>
}

export default function SessionGate({ children }: { children: ReactNode }) {
  const token = useSyncExternalStore(subscribe, tokenStore.get)
  const { pathname } = useLocation()
  if (!token) return pathname === '/login' ? <LoginPage /> : <Navigate replace to="/login" />
  // Never reuse the previous account's mounted views during a cross-tab sign-in.
  return <VerifiedSession key={token} token={token}>{children}</VerifiedSession>
}
