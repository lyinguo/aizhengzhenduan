import { useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ChevronDown, ChevronUp, Lock } from 'lucide-react'
import { login } from '../../lib/api'
import { PLATFORM_NAME } from '../../lib/branding'
import { Button, ErrorNotice, Field, Input } from '../../components/ui'
import { errorMessage } from '../../components/console/utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


function resolveRedirect(raw: string | null): string {
  if (raw && raw.startsWith('/') && !raw.startsWith('//')) return raw
  return '/console'
}

export default function LoginPage() {
  useI18n()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<unknown>(null)
  const [loading, setLoading] = useState(false)
  const [showAccounts, setShowAccounts] = useState(false)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const name = username.trim()
    if (!name) {
      setFieldError('请输入用户名')
      return
    }
    if (!password) {
      setFieldError('请输入密码')
      return
    }
    setFieldError(null)
    setSubmitError(null)
    setLoading(true)
    try {
      await login(name, password)
      navigate(resolveRedirect(searchParams.get('redirect')), { replace: true })
    } catch (error) {
      setSubmitError(error)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-sand-100 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="lamina-card p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-pine-600 text-base font-semibold text-white">
              AI
            </span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-ink">{PLATFORM_NAME}</h1>
              <p className="text-xs uppercase tracking-[0.18em] text-ink-400">{t("管理后台")}</p>
            </div>
          </div>

          <p className="mt-5 text-sm leading-relaxed text-ink-500">
            {t("登录管理后台以管理门户内容、切片与模型资产，并查看分析任务。")}</p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
            <Field label={t("用户名")} required>
              <Input
                value={username}
                autoComplete="username"
                autoFocus
                maxLength={64}
                disabled={loading}
                placeholder={t("请输入用户名")}
                onChange={(event) => setUsername(event.target.value)}
              />
            </Field>
            <Field label={t("密码")} required>
              <Input
                type="password"
                value={password}
                autoComplete="current-password"
                maxLength={128}
                disabled={loading}
                placeholder={t("请输入密码")}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>

            {t(fieldError ? (
              <p role="alert" className="text-sm text-coral-600">
                {t(fieldError)}
              </p>
            ) : null)}
            {t(submitError ? <ErrorNotice error={new Error(errorMessage(submitError, '登录失败'))} /> : null)}

            <Button
              type="submit"
              size="lg"
              className="w-full"
              loading={loading}
              icon={<Lock className="h-4 w-4" />}
            >
              {t("登录")}</Button>
          </form>
        </div>

        <div className="mt-5 rounded-2xl border border-sand-300/70 bg-sand-50/70 px-5 py-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-ink-400">{t("仅供科研使用 · 输出不构成诊断意见")}</p>
            <button
              type="button"
              aria-expanded={showAccounts}
              onClick={() => setShowAccounts((value) => !value)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-pine-700 hover:bg-sand-200"
            >
              {t("默认账号")}{t(showAccounts ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />)}
            </button>
          </div>
          {t(showAccounts ? (
            <dl className="mt-3 space-y-1.5 border-t border-sand-300/60 pt-3 text-xs text-ink-500">
              <div className="flex items-center justify-between gap-3">
                <dt>{t("超级管理员")}</dt>
                <dd className="font-mono">admin / Lamina@2026</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt>{t("普通成员")}</dt>
                <dd className="font-mono">researcher / Lamina@2026</dd>
              </div>
            </dl>
          ) : null)}
        </div>
      </div>
    </div>
  )
}
