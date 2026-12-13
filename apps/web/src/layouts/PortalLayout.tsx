import { useEffect, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { Menu, X } from 'lucide-react'
import { api } from '../lib/api'
import { PLATFORM_NAME } from '../lib/branding'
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
}

interface FooterSetting {
  text?: string
  copyright?: string
  disclaimer?: string
  data_note?: string
}

interface PortalSettings {
  brand?: BrandSetting
  nav?: NavItem[]
  footer?: FooterSetting
}

/** 门户外壳：顶部导航 + 页脚。导航与页脚内容来自后台 CMS（/portal）。 */
export default function PortalLayout() {
  const { locale } = useI18n()
  const location = useLocation()
  const [settings, setSettings] = useState<PortalSettings>({})
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    api
      .get<{ settings: PortalSettings }>('/portal')
      .then((data) => { registerContentTranslations(data); setSettings(data.settings || {}) })
      .catch(() => setSettings({}))
  }, [])

  useEffect(() => {
    setMobileOpen(false)
  }, [location.pathname, location.hash])

  const brand = settings.brand || {}
  const previousSections = new Set(['#introduction', '#coverage', '#annotations', '#workspace', '#models', '/console'])
  const nav = [
    { label: '切片分析', href: '#models' },
    { label: '数据概况', href: '#coverage' },
    { label: '后台工作台', href: '/console' },
    ...(settings.nav || []).filter(item => !previousSections.has(item.href)),
  ]
  const footer = settings.footer || {}

  return (
    <div className="flex min-h-screen flex-col bg-sand-100">
      <header className="sticky top-0 z-40 border-b border-sand-300/60 bg-sand-50/90 backdrop-blur">
        <div className="lamina-container flex h-16 items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-pine-600 text-sm font-semibold text-white">
              AI
            </span>
            <span className="text-base font-semibold tracking-tight text-ink">
              {brand.name_zh || PLATFORM_NAME}
            </span>
          </Link>

          <TaskNotifications />
          <nav className="hidden items-center gap-6 md:flex">
            {t(nav.map((item) => (
              <PortalLink key={item.href} href={item.href} className="text-sm text-ink-500 transition-colors hover:text-pine-700">
                {t(item.label)}
              </PortalLink>
            )))}
          </nav>

          <button
            type="button"
            aria-label={t("展开导航")}
            className="rounded-lg p-2 text-ink-500 hover:bg-sand-200 md:hidden"
            onClick={() => setMobileOpen((v) => !v)}
          >
            {t(mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />)}
          </button>
        </div>

        {t(mobileOpen ? (
          <div className="border-t border-sand-300/60 bg-sand-50 px-4 py-3 md:hidden">
            <div className="flex flex-col gap-2">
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

      <footer className="border-t border-sand-300/60 bg-sand-50">
        <div className="lamina-container flex flex-col gap-3 py-8 text-xs text-ink-400">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t(footer.copyright)}</span>
            <span className="text-coral-600">{t(footer.disclaimer || '仅供科研使用')}</span>
          </div>
        </div>
      </footer>
    </div>
  )
}
