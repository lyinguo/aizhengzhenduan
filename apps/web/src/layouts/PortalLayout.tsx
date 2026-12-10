import { useEffect, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { Menu, X } from 'lucide-react'
import { api } from '../lib/api'
import { LanguageToggle, registerContentTranslations } from '../lib/i18n'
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
  const nav = settings.nav?.length
    ? settings.nav
    : [
        { label: '介绍', href: '#introduction' },
        { label: '数据覆盖', href: '#coverage' },
        { label: '功能演示', href: '#workspace' },
      ]
  const footer = settings.footer || {}

  const isHashLink = (href: string) => href.startsWith('#')

  return (
    <div className="flex min-h-screen flex-col bg-sand-100">
      <header className="sticky top-0 z-40 border-b border-sand-300/60 bg-sand-50/90 backdrop-blur">
        <div className="lamina-container flex h-16 items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-pine-600 text-sm font-semibold text-white">
              L
            </span>
            <span className="text-base font-semibold tracking-tight text-ink">
              {locale === 'en' ? (brand.name_en || 'Lamina Workbench') : (brand.name_zh || '层析阅片台')}
            </span>
            <span className={locale === 'en' ? 'hidden' : 'hidden text-xs uppercase tracking-[0.2em] text-ink-400 sm:inline'}>
              {t(brand.name_en || 'Lamina Workbench')}
            </span>
          </Link>

          <LanguageToggle />
          <nav className="hidden items-center gap-6 md:flex">
            {t(nav.map((item) =>
              isHashLink(item.href) ? (
                <a
                  key={item.href}
                  href={isHashLink(item.href) ? `/${item.href}` : item.href}
                  className="text-sm text-ink-500 transition-colors hover:text-pine-700"
                >
                  {t(item.label)}
                </a>
              ) : (
                <Link
                  key={item.href}
                  to={item.href}
                  className="text-sm text-ink-500 transition-colors hover:text-pine-700"
                >
                  {t(item.label)}
                </Link>
              ),
            ))}
            {t(brand.status_text ? (
              <span className="hidden items-center gap-1.5 rounded-full bg-pine-100 px-3 py-1 text-xs text-pine-700 lg:inline-flex">
                <span className="h-1.5 w-1.5 rounded-full bg-pine-600" />
                {t(brand.status_text)}
              </span>
            ) : null)}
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
              {t(nav.map((item) =>
                isHashLink(item.href) ? (
                  <a key={item.href} href={isHashLink(item.href) ? `/${item.href}` : item.href} className="rounded-lg px-2 py-2 text-sm text-ink-500">
                    {t(item.label)}
                  </a>
                ) : (
                  <Link key={item.href} to={item.href} className="rounded-lg px-2 py-2 text-sm text-ink-500">
                    {t(item.label)}
                  </Link>
                ),
              ))}
            </div>
          </div>
        ) : null)}
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-sand-300/60 bg-sand-50">
        <div className="lamina-container flex flex-col gap-3 py-8 text-xs text-ink-400">
          <p className="text-sm font-medium text-ink-500">{t(footer.text || '层析阅片台')}</p>
          {t(footer.data_note ? <p className="max-w-3xl leading-relaxed">{t(footer.data_note)}</p> : null)}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t(footer.copyright)}</span>
            <span className="text-coral-600">{t(footer.disclaimer || '仅供科研使用')}</span>
          </div>
        </div>
      </footer>
    </div>
  )
}
