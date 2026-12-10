import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { Pencil, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import { api, userStore } from '../../lib/api'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Spinner,
  pushToast,
} from '../../components/ui'
import { ConfirmDialog, DataTable } from '../../components/console/DataTable'
import type { AdminUser } from '../../components/console/types'
import { errorMessage, formatDateTime } from '../../components/console/utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface UserForm {
  username: string
  password: string
  fullName: string
  email: string
  isSuperuser: boolean
  isActive: boolean
}

const EMPTY_FORM: UserForm = {
  username: '',
  password: '',
  fullName: '',
  email: '',
  isSuperuser: false,
  isActive: true,
}

export default function UsersPage() {
  useI18n()
  const formId = useId()
  const [users, setUsers] = useState<AdminUser[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [query, setQuery] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [form, setForm] = useState<UserForm>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<AdminUser | null>(null)
  const [deletingBusy, setDeletingBusy] = useState(false)

  const currentUserId = userStore.get()?.id ?? null

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const data = await api.get<{ items: AdminUser[] }>('/admin/users')
      setUsers(data.items ?? [])
      setError(null)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return users
    return users.filter((user) => user.username.toLowerCase().includes(keyword))
  }, [query, users])

  const openCreate = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError(null)
    setModalOpen(true)
  }

  const openEdit = (user: AdminUser) => {
    setEditing(user)
    setForm({
      username: user.username,
      password: '',
      fullName: user.full_name ?? '',
      email: user.email ?? '',
      isSuperuser: user.is_superuser,
      isActive: user.is_active,
    })
    setFormError(null)
    setModalOpen(true)
  }

  const closeModal = () => {
    if (!saving) setModalOpen(false)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const username = form.username.trim()
    const email = form.email.trim()
    const fullName = form.fullName.trim()

    if (!editing) {
      if (!username) {
        setFormError('请填写用户名')
        return
      }
      if (username.length > 64) {
        setFormError('用户名不能超过 64 个字符')
        return
      }
      if (form.password.length < 8) {
        setFormError('密码至少 8 位')
        return
      }
    } else if (form.password && form.password.length < 8) {
      setFormError('新密码至少 8 位')
      return
    }
    if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) {
      setFormError('邮箱格式不正确')
      return
    }
    if (fullName.length > 128) {
      setFormError('姓名不能超过 128 个字符')
      return
    }

    setSaving(true)
    setFormError(null)
    try {
      if (editing) {
        const body: Record<string, unknown> = {
          full_name: fullName || null,
          email: email || null,
          is_active: form.isActive,
          is_superuser: form.isSuperuser,
        }
        if (form.password) body.password = form.password
        await api.patch(`/admin/users/${editing.id}`, body)
        pushToast(`已更新用户 ${editing.username}`, 'success')
      } else {
        await api.post('/admin/users', {
          username,
          password: form.password,
          full_name: fullName || null,
          email: email || null,
          is_superuser: form.isSuperuser,
        })
        pushToast(`已创建用户 ${username}`, 'success')
      }
      setModalOpen(false)
      await load(true)
    } catch (err) {
      setFormError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!deleting) return
    setDeletingBusy(true)
    try {
      await api.del(`/admin/users/${deleting.id}`)
      pushToast(`已删除用户 ${deleting.username}`, 'success')
      setDeleting(null)
      await load(true)
    } catch (err) {
      pushToast(errorMessage(err), 'error')
    } finally {
      setDeletingBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-pine-600">{t("用户与权限")}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">{t("用户与权限")}</h1>
          <p className="mt-1 text-sm text-ink-400">{t("管理后台账号、密码与超级管理员权限。")}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            icon={<RefreshCw className="h-4 w-4" />}
            onClick={() => void load(true)}
          >
            {t("刷新")}</Button>
          <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={openCreate}>
            {t("新建用户")}</Button>
        </div>
      </header>

      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" />
            <Input
              value={query}
              placeholder={t("按用户名搜索")}
              aria-label={t("按用户名搜索")}
              className="pl-9"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <p className="text-xs tabular-nums text-ink-400">
            {t("共")}{t(filtered.length)} / {t(users.length)} {t("位用户")}</p>
        </div>

        {t(error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null)}

        {t(loading && !users.length ? (
          <Spinner label={t("正在加载用户列表")} />
        ) : (
          <DataTable
            columns={[
              {
                key: 'username',
                label: '用户名',
                render: (row) => (
                  <div>
                    <p className="font-medium text-ink">{t(row.username)}</p>
                    <p className="text-xs text-ink-400">{t(row.full_name || '—')}</p>
                  </div>
                ),
              },
              {
                key: 'email',
                label: '邮箱',
                render: (row) => <span className="text-xs text-ink-500">{t(row.email || '—')}</span>,
              },
              {
                key: 'role',
                label: '角色',
                className: 'w-28',
                render: (row) => (
                  <Badge tone={row.is_superuser ? 'pine' : 'neutral'}>{t(row.is_superuser ? '超级管理员' : '成员')}</Badge>
                ),
              },
              {
                key: 'state',
                label: '状态',
                className: 'w-24',
                render: (row) => (
                  <Badge tone={row.is_active ? 'pine' : 'coral'}>{t(row.is_active ? '已启用' : '已停用')}</Badge>
                ),
              },
              {
                key: 'created_at',
                label: '创建时间',
                className: 'w-40',
                render: (row) => <span className="font-mono text-xs text-ink-400">{t(formatDateTime(row.created_at))}</span>,
              },
              {
                key: 'last_login_at',
                label: '最后登录',
                className: 'w-40',
                render: (row) => (
                  <span className="font-mono text-xs text-ink-400">{t(formatDateTime(row.last_login_at))}</span>
                ),
              },
            ]}
            rows={filtered}
            getRowKey={(row) => row.id}
            empty={
              <EmptyState
                title={t(query.trim() ? '没有匹配的用户' : '暂无用户')}
                description={t(query.trim() ? '请更换用户名关键字后重试。' : '点击右上角「新建用户」创建第一个账号。')}
              />
            }
            actions={(row) => {
              const isSelf = row.id === currentUserId
              return (
                <div className="flex items-center justify-end gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Pencil className="h-3.5 w-3.5" />}
                    onClick={() => openEdit(row)}
                  >
                    {t("编辑")}</Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-coral-600 hover:bg-coral-100"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    disabled={isSelf}
                    title={t(isSelf ? '不能删除当前登录账号' : undefined)}
                    onClick={() => setDeleting(row)}
                  >
                    {t("删除")}</Button>
                </div>
              )
            }}
          />
        ))}
      </Card>

      <Modal
        open={modalOpen}
        title={t(editing ? `编辑用户：${editing.username}` : '新建用户')}
        onClose={closeModal}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={closeModal} disabled={saving}>
              {t("取消")}</Button>
            <Button type="submit" form={formId} loading={saving}>
              {t(editing ? '保存修改' : '创建')}
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={handleSubmit} className="space-y-4">
          <Field label={t("用户名")} required hint={editing ? '创建后不可修改' : '登录时使用，不超过 64 个字符'}>
            <Input
              value={form.username}
              disabled={saving || Boolean(editing)}
              maxLength={64}
              autoComplete="off"
              onChange={(event) => setForm((prev) => ({ ...prev, username: event.target.value }))}
            />
          </Field>
          <Field
            label={t(editing ? '重置密码' : '密码')}
            required={!editing}
            hint={editing ? '留空表示不修改密码；填写则至少 8 位' : '至少 8 位'}
          >
            <Input
              type="password"
              value={form.password}
              disabled={saving}
              autoComplete="new-password"
              maxLength={128}
              onChange={(event) => setForm((prev) => ({ ...prev, password: event.target.value }))}
            />
          </Field>
          <Field label={t("姓名")}>
            <Input
              value={form.fullName}
              disabled={saving}
              maxLength={128}
              onChange={(event) => setForm((prev) => ({ ...prev, fullName: event.target.value }))}
            />
          </Field>
          <Field label={t("邮箱")}>
            <Input
              type="email"
              value={form.email}
              disabled={saving}
              maxLength={255}
              onChange={(event) => setForm((prev) => ({ ...prev, email: event.target.value }))}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={form.isSuperuser}
              disabled={saving}
              onChange={(event) => setForm((prev) => ({ ...prev, isSuperuser: event.target.checked }))}
              className="h-4 w-4 rounded border-sand-300 text-pine-600 focus:ring-pine-500"
            />
            <span>{t("超级管理员（可管理门户内容、用户与全部项目）")}</span>
          </label>
          {t(editing ? (
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={form.isActive}
                disabled={saving}
                onChange={(event) => setForm((prev) => ({ ...prev, isActive: event.target.checked }))}
                className="h-4 w-4 rounded border-sand-300 text-pine-600 focus:ring-pine-500"
              />
              <span>{t("账号已启用（停用后无法登录）")}</span>
            </label>
          ) : null)}
          {t(formError ? (
            <p
              role="alert"
              className="rounded-xl border border-coral-500/30 bg-coral-100/60 px-3 py-2 text-sm text-coral-600"
            >
              {t(formError)}
            </p>
          ) : null)}
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title={t("删除用户")}
        description={
          t(<>
            <p>{t("确定删除用户「")}{t(deleting?.username ?? '')}{t("」吗？该操作不可撤销。")}</p>
            <p className="text-xs text-ink-400">{t("该用户创建的项目成员关系与任务记录将按后端规则一并处理。")}</p>
          </>)
        }
        loading={deletingBusy}
        onConfirm={() => void handleDelete()}
        onClose={() => {
          if (!deletingBusy) setDeleting(null)
        }}
      />
    </div>
  )
}
