import { createContext, useContext, useEffect, useState } from 'react'
import english from './locales/en.json'

type Locale = 'zh' | 'en'
const dictionary: Record<string, string> = english
function initialLocale(): Locale {
  try { return localStorage.getItem('lamina_locale') === 'en' ? 'en' : 'zh' } catch { return 'zh' }
}
let activeLocale: Locale = initialLocale()
const LocaleContext = createContext<{ locale: Locale; setLocale: (locale: Locale) => void }>({ locale: activeLocale, setLocale: () => undefined })

/** Translate interface text only. Unrecognized user/CMS content is preserved verbatim. */
export function t<T>(value: T): T {
  if (activeLocale !== 'en' || typeof value !== 'string') return value
  const translated = dictionary[value] ?? dictionary[value.trim()]
  return (translated === undefined ? value : translated) as T
}

export function useI18n() { return useContext(LocaleContext) }

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>(initialLocale)
  activeLocale = locale
  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN'
    try { localStorage.setItem('lamina_locale', locale) } catch { /* Private browsing can deny storage. */ }
  }, [locale])
  return <LocaleContext.Provider value={{ locale, setLocale }}>{children}</LocaleContext.Provider>
}

export function LanguageToggle() {
  const { locale, setLocale } = useI18n()
  return <button type="button" aria-label={locale === 'zh' ? 'Switch to English' : '切换至中文'}
    onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
    className="rounded-lg border border-sand-300 px-3 py-1.5 text-xs text-ink-500 hover:border-pine-600">
    {locale === 'zh' ? 'EN' : '中文'}
  </button>
}
