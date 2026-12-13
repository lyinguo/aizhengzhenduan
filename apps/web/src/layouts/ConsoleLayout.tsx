import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useMatch } from 'react-router-dom'
import { evaluationUrl } from '../lib/evaluationSelection'
import {
  Database,
  FileStack,
  LayoutDashboard,
  ListChecks,
  Menu,
  Settings2,
  Users,
  X,
  Cpu,
  ChartColumn,
  Layers,
  Send,
  SlidersHorizontal,
} from 'lucide-react'
import { AccountControls } from '../components/SessionGate'
import { PLATFORM_NAME } from '../lib/branding'
import TaskNotifications from '../components/TaskNotifications'
// localized-interface-v1
import { t, useI18n } from '../lib/i18n'

const daily = [
  { to: '/console', label: '工作台', icon: LayoutDashboard },
  { to: '/console/slides', label: '切片与分析', icon: FileStack },
  { to: '/console/jobs', label: '任务中心', icon: ListChecks },
]
const models = [
  { to: '/console/data-center', label: '数据集管理', icon: Database },
  { to: '/console/catalog', label: '预置模型库', icon: Cpu },
  { to: '/console/training', label: '模型训练', icon: SlidersHorizontal },
  { to: '/console/evaluations', label: '模型评估', icon: ChartColumn },
  { to: '/console/model-versions', label: '模型版本', icon: Layers },
  { to: '/console/releases', label: '模型上架', icon: Send },
]
const other = [
  { to: '/console/cms', label: '门户内容', icon: Settings2 },
  { to: '/console/users', label: '用户与权限', icon: Users },
  { to: '/console/datasets', label: '旧版数据集', icon: Database },
  { to: '/console/models', label: '旧版训练台', icon: Cpu },
]

const NAV = [...daily, ...models, ...other]

/** 管理后台外壳：登录守卫 + 侧边导航。 */
export default function ConsoleLayout() {
  useI18n()
  const location = useLocation()
  const catalog = useMatch('/console/catalog/:modelId?')
  const history = useMatch('/console/model-versions')
  const query = new URLSearchParams(location.search)
  const evaluation = evaluationUrl({
    modelId: catalog?.params.modelId || (history ? query.get('model_id') || '' : ''),
    kind: catalog ? query.get('kind') || '' : '',
  })
  const viewing = location.pathname === '/console/viewer'
  const [sidebarOpen, setSidebarOpen] = useState(false)

  useEffect(() => setSidebarOpen(false), [location.pathname])
  // Give the slide canvas the full width after the usual console authentication.
  if (viewing)
    return (
      <div className="min-h-screen bg-sand-100 text-ink">
        <header className="flex items-center gap-4 border-b border-sand-300 bg-white px-4 py-2 text-sm">
          <Link to="/console" className="flex-1 font-medium">
            {PLATFORM_NAME} · {t('后台工作台')}
          </Link>
          <Link to="/console/jobs">{t('任务中心')}</Link>
          <TaskNotifications />
          <AccountControls />
        </header>
        <Outlet />
      </div>
    )

  const current = location.pathname === '/console/portal-models' ? '/console/releases' : location.pathname
  const active = NAV.find((item) => current === item.to || (item.to !== '/console' && current.startsWith(item.to + '/')))
  const renderLinks = (items: typeof NAV) =>
    items.map((item) => {
      const Icon = item.icon
      return (
        <NavLink
          key={item.to}
          to={item.to === '/console/evaluations' ? evaluation : item.to}
          end={item.to === '/console'}
          onClick={() => setSidebarOpen(false)}
          className={({ isActive }) =>
            `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${isActive || active === item ? 'bg-pine-600 text-white' : 'text-ink-500 hover:bg-sand-200 hover:text-ink'}`
          }
        >
          <Icon className="h-4 w-4" />
          {t(item.label)}
        </NavLink>
      )
    })

  return (
    <div className="flex min-h-screen bg-sand-100">
      {sidebarOpen && (
        <button
          type="button"
          className="fixed inset-0 z-30 bg-black/30 lg:hidden"
          aria-label={t('关闭菜单')}
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-40 h-dvh w-56 shrink-0 border-r border-sand-300/70 bg-sand-50 transition-transform lg:sticky lg:top-0 lg:translate-x-0 ${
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
            aria-label={t('收起侧栏')}
            className="rounded-lg p-1 text-ink-400 hover:bg-sand-200 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="lamina-scroll flex max-h-[calc(100dvh-64px)] flex-col gap-1 overflow-y-auto p-3">
          {renderLinks(daily)}
          <p className="mt-2 border-t border-sand-300/60 px-3 pb-1 pt-4 text-xs font-medium text-ink-400">
            {t('训练与发布')}
          </p>
          {renderLinks(models)}
          <details
            key={current}
            open={!!active && other.includes(active)}
            className="mt-2 border-t border-sand-300/60 pt-2"
          >
            <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-ink-500">
              {t('其他管理')}
            </summary>
            {renderLinks(other)}
          </details>
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-sand-300/60 bg-sand-100/90 px-4 backdrop-blur">
          <button
            type="button"
            aria-label={t('展开侧栏')}
            className="rounded-lg p-2 text-ink-500 hover:bg-sand-200 lg:hidden"
            onClick={() => setSidebarOpen(true)}
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
            <Link to="/console">{t('后台工作台')}</Link>
            {active && active.to !== '/console' && <span className="text-ink-400"> / {t(active.label)}</span>}
          </span>
          <TaskNotifications />
          <AccountControls />
        </header>

        <main className="lamina-scroll flex-1 overflow-x-hidden p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
