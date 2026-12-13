import { createContext, useContext, useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import english from './locales/en.json'
import terms from '../../../../services/backend/app/services/translation_terms.json'
import phrases from '../../../../services/backend/app/services/translation_phrases.json'
import { api, tokenStore } from './api'
import { PLATFORM_NAME } from './branding'
import { bilingualPairs, chineseInlineTerms } from './content-lexicon'
import { isTechnicalDisplayValue } from './technicalText'

export type Locale = 'zh' | 'en'
const dictionary: Record<string, string> = { ...english, ...terms, ...phrases }
const reverse = Object.fromEntries(Object.entries(dictionary).map(([zh, en]) => [en.toLowerCase(), zh]))
const kindNames: Record<string, string> = { tissue_mask: '组织前景估计', tissue_semantic: '组织语义分割',
  nuclei_segmentation: '细胞核分割与分型', fine_tissue: '九类结直肠组织分类', lung_segmentation: '肺腺癌区域分割（研究基线）',
  virtual_her2: 'H&E→HER2 虚拟染色', virtual_shg: 'H&E→SHG 虚拟染色', tumor_heatmap: '肿瘤分布热图' }
// Saved jobs can supply the original display label instead of the task key.
for (const label of [kindNames.virtual_her2, kindNames.virtual_shg]) {
  kindNames[label + '（研究预测）'] = label
}
function initialLocale(): Locale {
  return 'zh'
}
let activeLocale: Locale = initialLocale()
let generation = 0
let inFlight = 0
let inFlightLanguage: Locale | null = null
let flushTimer = 0
const cache = new Map<string, string>()
const reviewed = new Map<string, string>()
const requested = new Set<string>()
const queue = new Map<string, { text: string; language: Locale }>()
const failures = new Map<string, string>()
const EVENT = 'lamina-translations-updated'
const notify = () => window.dispatchEvent(new Event(EVENT))
const keyFor = (text: string, language: Locale) => language + '\0' + text

export function registerContentTranslations(payload: unknown) {
  for (const [chinese, english] of bilingualPairs(payload)) {
    reviewed.set(keyFor(chinese, 'en'), english)
    reviewed.set(keyFor(english, 'zh'), chinese)
  }
  notify()
}

function needsTranslation(text: string): boolean {
  if (isTechnicalDisplayValue(text)) return false
  if (text === PLATFORM_NAME || !text.trim() || /^(?:llm:[\w.-]+|PathMNIST(?: ResNet18)?|HoVer-NeXt(?: PanNuke(?: tiny fold 1)?)?|Qwen[\w.-]*|Lamina Lung U-Net|UW-LOCI SHG generator|BCI attention_unet_32|MedMNIST PathMNIST ResNet18 28 seed1)$/i.test(text)) return false
  if (/^[A-Za-z0-9_./:@-]+$/.test(text) && /(?:[_/@]|-v?\d)/i.test(text)) return false
  if (/^(?:SAM ViT-[BLH]|Phikon(?:-v2)?|DINOv2)$/i.test(text)) return false
  if (activeLocale === 'en') return /[\u3400-\u9fff]/.test(text)
  return /[a-z]/i.test(text) && !/[\u3400-\u9fff]/.test(text) &&
    !/^[A-Z\d_./:%+\-×²³·\s]+$/.test(text) && !/^[\da-f-]{32,}$/i.test(text) &&
    !/^(?:https?:\/\/|\/|[\w-]+\.(?:tiff?|svs|png|jpe?g|pdf|json|npy)$)/i.test(text)
}

async function flush() {
  flushTimer = 0
  if (inFlight || !queue.size) return
  const batch = Array.from(queue.entries()).slice(0, 16)
  const language = batch[0][1].language
  const selected = batch.filter(([, row]) => row.language === language)
  selected.forEach(([key]) => queue.delete(key))
  const version = generation
  inFlight = selected.length; inFlightLanguage = language; notify()
  try {
    const result = await api.post<{ items: Array<{ text?: string; error?: { message: string } }> }>('/translations',
      { language, texts: selected.map(([, row]) => row.text) })
    if (version !== generation) return
    selected.forEach(([key], index) => {
      const item = result.items[index]
      if (typeof item?.text === 'string') cache.set(key, item.text)
      else failures.set(key, item?.error?.message || 'Translation failed')
    })
  } catch (error) {
    if (version === generation) selected.forEach(([key]) => failures.set(key, error instanceof Error ? error.message : 'Translation failed'))
  } finally {
    inFlight = 0; inFlightLanguage = null; notify()
    if (queue.size) flushTimer = window.setTimeout(() => void flush(), 0)
  }
}

/** Reviewed UI terminology, then owner-isolated real model translation in memory. */
export function t<T>(value: T): T {
  if (typeof value !== 'string') return value
  const source = kindNames[value] || value
  if (source === PLATFORM_NAME) return source as T
  if (source.includes(PLATFORM_NAME)) {
    return source.split(PLATFORM_NAME).map(part => !part.trim() ? part :
      (part.match(/^\s*/)?.[0] || '') + t(part.trim()) + (part.match(/\s*$/)?.[0] || '')).join(PLATFORM_NAME) as T
  }
  if (/^[^\n]+\.(?:tiff?|svs|png|jpe?g|pdf|npy|json)$/i.test(source)) return source as T
  if (activeLocale === 'zh' && /[\u3400-\u9fff]/.test(source)) return chineseInlineTerms(source, terms) as T
  const explicit = reviewed.get(keyFor(source, activeLocale))
  if (explicit !== undefined) return explicit as T
  if (activeLocale === 'en') {
    const known = dictionary[source] ?? dictionary[source.trim()]
    if (known !== undefined) return known as T
  } else {
    if (kindNames[value]) return source as T
    if (reverse[source.toLowerCase()]) return reverse[source.toLowerCase()] as T
  }
  if (!needsTranslation(source) || !tokenStore.get()) return source as T
  const key = keyFor(source, activeLocale)
  if (cache.has(key)) return cache.get(key) as T
  if (!requested.has(key)) {
    requested.add(key); queue.set(key, { text: source, language: activeLocale })
    if (!flushTimer && !inFlight) flushTimer = window.setTimeout(() => void flush(), 100)
  }
  return source as T
}

const LocaleContext = createContext<{ locale: Locale; setLocale: (locale: Locale) => void; revision: number }>(
  { locale: activeLocale, setLocale: () => undefined, revision: 0 })
export function useI18n() { return useContext(LocaleContext) }

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const [locale, setLocale] = useState<Locale>(initialLocale)
  const [revision, setRevision] = useState(0)
  activeLocale = locale
  useEffect(() => {
    const update = () => setRevision((value) => value + 1)
    const clear = () => { generation++; cache.clear(); reviewed.clear(); requested.clear(); queue.clear(); failures.clear(); update() }
    window.addEventListener(EVENT, update)
    window.addEventListener('lamina-auth-changed', clear)
    return () => { window.removeEventListener(EVENT, update); window.removeEventListener('lamina-auth-changed', clear) }
  }, [])
  useEffect(() => {
    // A previous page/language must not leave a false error on current content.
    // Retain successful owner-scoped translations, and retry current text.
    generation++; requested.clear(); queue.clear(); failures.clear(); notify()
  }, [locale, location.pathname, location.hash])
  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN'
    try { localStorage.setItem('lamina_locale', locale) } catch { /* Only the locale preference is persisted. */ }
  }, [locale])
  const failed = Array.from(failures.keys()).filter((key) => key.startsWith(locale + '\0')).length
  const pending = Array.from(queue.values()).filter((row) => row.language === locale).length + (inFlightLanguage === locale ? inFlight : 0)
  const retry = () => {
    for (const key of failures.keys()) { requested.delete(key); failures.delete(key) }
    setRevision((value) => value + 1)
  }
  return <LocaleContext.Provider value={{ locale, setLocale, revision }}>{children}
    {pending || failed ? <div role="status" className="fixed bottom-3 left-3 z-50 max-w-sm rounded-xl border border-sand-300 bg-white/95 px-3 py-2 text-xs shadow">
      {pending ? (locale === 'en' ? 'Translating dynamic content locally…' : '正在本机翻译动态内容…') : null}
      {failed ? <button type="button" onClick={retry} className="ml-2 underline"
        title={Array.from(failures.entries()).filter(([key]) => key.startsWith(locale + '\0')).map(([key, message]) => key.slice(3, 163) + ': ' + message).join('\n')}
      >{locale === 'en' ? 'Some text remains original · Retry' : '部分内容保留原文 · 重试'}</button> : null}
    </div> : null}
  </LocaleContext.Provider>
}

export function LanguageToggle() {
  const { locale, setLocale } = useI18n()
  return <button type="button" aria-label={locale === 'zh' ? 'Switch to English' : '切换至中文'}
    onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
    className="rounded-lg border border-sand-300 px-3 py-1.5 text-xs text-ink-500 hover:border-pine-600">
    {locale === 'zh' ? 'EN' : '中文'}
  </button>
}
