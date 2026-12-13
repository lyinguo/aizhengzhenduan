import { useState, type FormEvent } from 'react'
import { Lock } from 'lucide-react'
import { Link } from 'react-router-dom'
import { login } from '../../lib/api'
import { PLATFORM_NAME } from '../../lib/branding'
import { Button, ErrorNotice, Field, Input } from '../../components/ui'
import { errorMessage } from '../../components/console/utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


export default function LoginPage() {
  useI18n()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<unknown>(null)
  const [loading, setLoading] = useState(false)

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
              <p className="text-sm text-ink-500">{t("后台工作台")} · {t("用户登录")}</p>
            </div>
          </div>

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
          <Link className="mt-5 block text-center text-sm text-pine-700" to="/">{t('返回首页')}</Link>
        </div>
      </div>
    </div>
  )
}
