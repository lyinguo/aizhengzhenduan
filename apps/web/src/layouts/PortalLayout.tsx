import { useEffect, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { Menu, X } from 'lucide-react'
import { api } from '../lib/api'
import { PLATFORM_NAME } from '../lib/branding'
import { AccountControls } from '../components/SessionGate'
import TaskNotifications from '../components/TaskNotifications'
import { PortalLink } from '../components/portal/PortalLink'
import { registerContentTranslations } from '../lib/i18n'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface BrandSetting {
  name_zh?: string
  name_en?: string
  tagline?: string
  status_text?: string
}

interface NavItem {
  label: string
  href: string
  visible?: boolean
}

interface FooterSetting {
  text?: string
  copyright?: string
  data_note?: string
}

interface PortalSettings {
  brand?: BrandSetting
  nav?: NavItem[]
  footer?: FooterSetting
}

/** 门户外壳：顶部导航 + 页脚。导航与页脚内容来自后台 CMS（/portal）。 */
export default function PortalLayout() {
  useI18n()
  const location = useLocation()
  const [settings, setSettings] = useState<PortalSettings>({})
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    let active = true
    const load = () => {
      api.get<{ settings: PortalSettings }>('/portal')
        .then(data => {
          if (!active) return
          registerContentTranslations(data)
          setSettings(data.settings || {})
        })
        .catch(() => { /* Keep the last successfully loaded header. */ })
    }
    const onPublished = (event: StorageEvent) => {
      if (event.key === 'portal-menu-updated') load()
    }
    load()
    window.addEventListener('storage', onPublished)
    return () => {
      active = false
      window.removeEventListener('storage', onPublished)
    }
  }, [])

  useEffect(() => {
    setMobileOpen(false)
  }, [location.pathname, location.hash])

  const brand = settings.brand || {}
  const nav = (settings.nav || []).filter(item => item.visible !== false)
  const copyright = settings.footer?.copyright

  return (
    <div className="flex min-h-screen flex-col bg-sand-100">
      <header className="sticky top-0 z-40 border-b border-sand-300/60 bg-sand-50/90 backdrop-blur">
        <div className="lamina-container flex h-16 items-center justify-between gap-2 sm:gap-4">
          <Link to="/" className="flex shrink-0 items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-pine-600 text-sm font-semibold text-white">
              AI
            </span>
            <span className="text-base font-semibold tracking-tight text-ink">
              {brand.name_zh || PLATFORM_NAME}
            </span>
          </Link>

          <nav className="hidden min-w-0 items-center gap-6 overflow-x-auto whitespace-nowrap lg:flex">
            {t(nav.map((item) => (
              <PortalLink key={item.href} href={item.href} className="text-sm text-ink-500 transition-colors hover:text-pine-700">
                {t(item.label)}
              </PortalLink>
            )))}
          </nav>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <TaskNotifications />
            <AccountControls />
          </div>

          {nav.length > 0 && <button
            type="button"
            aria-label={t("展开导航")}
            className="rounded-lg p-2 text-ink-500 hover:bg-sand-200 lg:hidden"
            onClick={() => setMobileOpen((v) => !v)}
          >
            {t(mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />)}
          </button>}
        </div>

        {t(mobileOpen && nav.length > 0 ? (
          <div className="border-t border-sand-300/60 bg-sand-50 px-4 py-3 lg:hidden">
            <div className="flex max-h-[65vh] flex-col gap-2 overflow-y-auto break-words">
              {t(nav.map((item) => (
                <PortalLink key={item.href} href={item.href} onClick={() => setMobileOpen(false)} className="rounded-lg px-2 py-2 text-sm text-ink-500">
                  {t(item.label)}
                </PortalLink>
              )))}
            </div>
          </div>
        ) : null)}
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      {copyright && (
        <footer className="border-t border-sand-300/60 bg-sand-50">
          <div className="lamina-container py-8 text-xs text-ink-400">{t(copyright)}</div>
        </footer>
      )}
    </div>
  )
}
