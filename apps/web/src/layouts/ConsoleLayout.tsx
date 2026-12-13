import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom'
import {
  Database,
  FileStack,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Settings2,
  Users,
  X,
  Cpu,
} from 'lucide-react'
import { api, logout, tokenStore, userStore, type AuthUser } from '../lib/api'
import { PLATFORM_NAME } from '../lib/branding'
import { Button } from '../components/ui'
import TaskNotifications from '../components/TaskNotifications'
import { LanguageToggle } from '../lib/i18n'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


const NAV = [
  { to: '/console', label: '总览', icon: LayoutDashboard, end: true },
  { to: '/console/cms', label: '门户内容', icon: Settings2 },
  { to: '/console/slides', label: '切片库', icon: FileStack },
  { to: '/console/datasets', label: '数据集', icon: Database },
  { to: '/console/data-center', label: '数据集管理中心', icon: Database },
  { to: '/console/catalog', label: '预置模型库', icon: Cpu },
  { to: '/console/training', label: '训练中心', icon: Cpu },
  { to: '/console/evaluations', label: '独立模型评估', icon: ListChecks },
  { to: '/console/releases', label: '模型上架管理', icon: Cpu },
  { to: '/console/models', label: '模型与训练台', icon: Cpu },
  { to: '/console/jobs', label: '任务中心', icon: ListChecks },
  { to: '/console/users', label: '用户与权限', icon: Users },
]

/** 管理后台外壳：登录守卫 + 侧边导航。 */
export default function ConsoleLayout() {
  useI18n()
  const navigate = useNavigate()
  const [user, setUser] = useState<AuthUser | null>(userStore.get())
  const [checking, setChecking] = useState(true)
  const [sidebarOpen, setSidebarOpen] = useState(false)

  useEffect(() => {
    if (!tokenStore.get()) {
      navigate('/console/login', { replace: true })
      return
    }
    api
      .get<{ user: AuthUser }>('/auth/me')
      .then((data) => {
        setUser(data.user)
        userStore.set(data.user)
      })
      .catch(() => {
        tokenStore.clear()
        navigate('/console/login', { replace: true })
      })
      .finally(() => setChecking(false))
  }, [navigate])

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-sand-100 text-sm text-ink-400">
        {t("正在验证登录状态…")}</div>
    )
  }

  const handleLogout = async () => {
    await logout()
    navigate('/console/login', { replace: true })
  }

  return (
    <div className="flex min-h-screen bg-sand-100">
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 border-r border-sand-300/70 bg-sand-50 transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-sand-300/60 px-5">
          <Link to="/" className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-pine-600 text-xs font-semibold text-white">
              AI
            </span>
            <span className="text-sm font-semibold text-ink">{PLATFORM_NAME}</span>
          </Link>
          <button
            type="button"
            aria-label={t("收起侧栏")}
            className="rounded-lg p-1 text-ink-400 hover:bg-sand-200 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex flex-col gap-1 p-3">
          {t(NAV.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => setSidebarOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive ? 'bg-pine-600 text-white' : 'text-ink-500 hover:bg-sand-200 hover:text-ink'
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                {t(item.label)}
              </NavLink>
            )
          }))}
        </nav>

        <div className="absolute inset-x-0 bottom-0 border-t border-sand-300/60 p-4">
          <LanguageToggle />
          <p className="truncate text-xs font-medium text-ink">{t(user?.username)}</p>
          <p className="truncate text-[11px] text-ink-400">
            {t(user?.is_superuser ? '超级管理员' : '成员')}
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="mt-3 w-full justify-start"
            icon={<LogOut className="h-4 w-4" />}
            onClick={handleLogout}
          >
            {t("退出登录")}</Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-sand-300/60 bg-sand-100/90 px-4 backdrop-blur">
          <button
            type="button"
            aria-label={t("展开侧栏")}
            className="rounded-lg p-2 text-ink-500 hover:bg-sand-200 lg:hidden"
            onClick={() => setSidebarOpen(true)}
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="flex-1 text-sm font-medium text-ink">{PLATFORM_NAME} · {t("管理后台")}</span>
          <TaskNotifications />
        </header>

        <main className="lamina-scroll flex-1 overflow-x-hidden p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
