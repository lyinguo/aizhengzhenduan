import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, Modal, SectionTitle, Tabs } from '../../components/ui'
import { formatDateTime } from '../../components/console/data-format'
import { t, useI18n } from '../../lib/i18n'
import { lifecycleState } from '../../lib/lifecycleState'
import { analysisName, slideLabel } from '../../lib/clinicalPresentation'
import { evaluationUrl } from '../../lib/evaluationSelection'
import {
  actionBody,
  actionName,
  candidates,
  coreKinds,
  demoOnly,
  pendingRelease,
  releaseAction,
} from '../../lib/releaseSteps'

const input = 'mt-1 w-full min-w-0 rounded-lg border border-sand-300 bg-white p-2 text-sm'
const label = (kind: string) => t(analysisName(kind, kind))
const stageTitle = (row: any) =>
  t(
    row.state === 'listed'
      ? '已上架，待切换'
      : row.state === 'pending_review' && !row.checks?.preflight?.api_smoke
        ? '待检查'
        : lifecycleState(row.state),
  )
const versionLabel = (v: any) => v?.number || v?.version || t('原始配置')
const title = (v: any) =>
  v ? [v.model_name || v.model?.name, versionLabel(v)].filter(Boolean).join(' · ') : t('原始配置')

export default function ReleaseCenter() {
  const [search] = useSearchParams()
  return <ReleaseWorkspace key={search.toString()} search={search} />
}

function ReleaseWorkspace({ search }: { search: URLSearchParams }) {
  useI18n()
  const requested = search.get('version') || ''
  const [filter, setFilter] = useState(search.get('kind') || '')
  const [version, setVersion] = useState(requested)
  const [environment, setEnvironment] = useState(
    search.get('environment') === 'production' ? 'production' : 'portal_demo',
  )
  const demo = environment === 'portal_demo'
  const envName = t(demo ? '门户演示' : '正式部署')
  const [tab, setTab] = useState(requested ? 'apply' : 'current')
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [selected, setSelected] = useState('')
  const [slide, setSlide] = useState('')
  const [use, setUse] = useState('research')
  const [notes, setNotes] = useState('')
  const [message, setMessage] = useState('')
  const [confirm, setConfirm] = useState(false)

  const load = async () => {
    setRefreshing(true)
    try {
      const releases = await api.get<any>('/lifecycle/releases')
      setData({ ...releases, models: [], evaluations: [], loaded: false })
    } finally {
      setRefreshing(false)
    }
  }
  useEffect(() => {
    void load().catch(setError)
  }, [])
  useEffect(() => {
    if (tab !== 'apply' || !data || data.loaded) return
    let active = true
    void Promise.all([api.get<any>('/lifecycle/catalog'), api.get<any>('/lifecycle/evaluations')])
      .then(([models, evaluations]) => {
        if (active) setData({ ...data, models: models.items, evaluations: evaluations.items, loaded: true })
      })
      .catch((e) => {
        if (active) setError(e)
      })
    return () => {
      active = false
    }
  }, [tab, data])
  const reset = () => {
    setSelected('')
    setConfirm(false)
    setError(null)
    setMessage('')
  }
  const show = (page: string, id = '') => {
    reset()
    setTab(page)
    setSelected(id)
  }
  const apply = (kind = '') => {
    setFilter(kind)
    setVersion('')
    setSlide('')
    setNotes('')
    setUse('research')
    show('apply')
  }
  const disabled = busy || refreshing
  const options = candidates(data?.models || [], data?.evaluations || [], environment)
  const bindings: any[] = (data?.bindings || []).filter(
    (b: any) => b.environment === environment && (demo || !demoOnly(b.kind)),
  )
  const current = (kind: string) => bindings.find((b) => b.kind === kind)
  const allRows: any[] = (data?.items || []).filter((r: any) => r.environment === environment)
  const visible = (r: any) => !filter || r.kind === filter
  const history = allRows.filter(visible)
  const todo = history.filter(pendingRelease)
  const slides: any[] = data?.slides || []
  const choices = options.filter(visible)
  const target = choices.find((v) => v.id === version)
  const evaluate = evaluationUrl({
    version: version || (filter && current(filter)?.current?.model_version_id),
    kind: filter,
  })
  const existing =
    target &&
    allRows.find(
      (r) => pendingRelease(r) && r.evaluation_id === target.evaluation.id && r.model_version_id === target.id,
    )
  const detail = allRows.find((r) => r.id === selected)
  const binding = detail && current(detail.kind)
  const activeId = binding?.current?.release_id
  const next = releaseAction(detail, activeId)
  const prior = detail?.previous_release_id && allRows.find((r) => r.id === detail.previous_release_id)
  const actionText = next === 'publish' ? (demo ? '切换门户演示' : '切换正式模型') : next ? actionName[next] : ''
  const act = async (fn: () => Promise<void>) => {
    if (disabled) return
    setBusy(true)
    setError(null)
    setMessage('')
    setConfirm(false)
    try {
      await fn()
    } catch (e) {
      setError(e)
    } finally {
      try {
        await load()
      } catch (e) {
        setError(e)
        setData(null)
      }
      setBusy(false)
    }
  }
  const create = () =>
    void act(async () => {
      if (!target || existing) return
      const row = await api.post<any>('/lifecycle/releases', {
        kind: target.kind,
        demo_slide_id: demo ? slide || slides[0]?.id : null,
        model_version_id: target.id,
        evaluation_id: target.evaluation.id,
        environment,
        intended_use: use,
        notes,
      })
      show('todo', row.id)
      setMessage('已创建申请，请检查模型。')
      setNotes('')
    })
  const perform = () =>
    void act(async () => {
      if (!next || !detail) return
      await api.post('/lifecycle/releases/' + detail.id + '/' + next, actionBody(next, binding?.generation || 0))
      setMessage(
        {
          check: '检查通过，请核对申请后审核。',
          approve: '审核通过，可以上架。',
          list: '上架完成，切换后才会生效。',
          publish: '切换成功',
          rollback: '已恢复上一版本',
        }[next],
      )
      if (next === 'publish' || next === 'rollback') setTab('history')
    })
  const rows = tab === 'todo' ? todo : history
  const named = (row: any) => title(row)
  const showRecord = (row: any) => show(pendingRelease(row) ? 'todo' : 'history', row.id)

  const renderCurrent = (b: any) => {
    const pending = allRows.find((r) => r.kind === b.kind && pendingRelease(r))
    const record = allRows.find((r) => r.id === b.current?.release_id)
    return (
      <div key={b.kind} className="flex flex-wrap items-center gap-3 py-4">
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="font-semibold">{label(b.kind)}</h3>
          {b.current && (
            <details className="mt-1 text-xs text-ink-500">
              <summary className="cursor-pointer">{t('版本详情')}</summary>
              <p className="mt-2 break-words text-sm">{named(b.current)}</p>
            </details>
          )}
        </div>
        {record ? (
          <button
            disabled={disabled}
            onClick={() => showRecord(record)}
            className="text-sm text-pine-700 underline"
          >
            {t('已切换 · 查看与恢复')}
          </button>
        ) : (
          <span className="text-xs text-ink-500">
            {t(b.current?.origin === 'installed' ? '预置模型' : '默认配置')}
          </span>
        )}
        {pending ? (
          <Button size="sm" disabled={disabled} onClick={() => showRecord(pending)}>
            {stageTitle(pending)} ›
          </Button>
        ) : (
          <Button size="sm" variant="secondary" disabled={disabled} onClick={() => apply(b.kind)}>
            {t('更换版本')}
          </Button>
        )}
      </div>
    )
  }
  const other = bindings.filter((b) => !coreKinds.includes(b.kind) && visible(b))
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle title={t('模型上架')} />
        <div className="flex items-center gap-2 text-sm">
          <label>
            {t('发布环境')}{' '}
            <select
              className="rounded-lg border border-sand-300 bg-white p-2"
              disabled={disabled}
              value={environment}
              onChange={(e) => {
                setEnvironment(e.target.value)
                setFilter('')
                setVersion('')
                show('current')
              }}
            >
              <option value="portal_demo">{t('门户演示')}</option>
              <option value="production">{t('正式部署')}</option>
            </select>
          </label>
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => {
              setError(null)
              void load().catch(setError)
            }}
          >
            {t('刷新')}
          </Button>
        </div>
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {!data && !error && <p role="status">{t('加载中…')}</p>}
      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tabs
              value={tab}
              onChange={(key) => {
                if (disabled || (tab === key && !selected)) return
                setFilter('')
                setVersion('')
                show(key)
              }}
              items={[
                { key: 'current', label: t('当前使用') },
                { key: 'apply', label: t('申请上架') },
                { key: 'todo', label: t('待处理') + ' (' + todo.length + ')' },
                { key: 'history', label: t('发布记录') },
              ]}
            />
            {filter && (
              <Button
                size="sm"
                variant="secondary"
                disabled={disabled}
                onClick={() => {
                  setFilter('')
                  setVersion('')
                  reset()
                }}
              >
                {label(filter)} × {t('显示全部')}
              </Button>
            )}
          </div>
          {!demo && <p className="text-sm text-coral-600">{t('当前是正式部署，切换将影响后续正式分析。')}</p>}
          {message && (
            <p role="status" className="text-sm text-pine-700">
              {t(message)}
            </p>
          )}
          {busy && <p role="status">{t('正在处理，请稍候…')}</p>}
          {tab === 'current' && (
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">
                  {envName} · {t('当前版本')}
                </h2>
                {demo && (
                  <Link className="text-sm text-pine-700" to="/#models">
                    {t('查看门户效果')} →
                  </Link>
                )}
              </div>
              <div className="mt-2 divide-y divide-sand-200">
                {coreKinds.map(current).filter(Boolean).filter(visible).map(renderCurrent)}
              </div>
              {other.length > 0 && (
                <details open={!!filter} className="border-t border-sand-200 pt-3">
                  <summary className="cursor-pointer text-sm text-ink-500">
                    {t('专项模型')} · {other.length}
                    {other.some((b) => b.current?.release_id) && (
                      <span className="ml-3 text-pine-700">
                        {other.filter((b) => b.current?.release_id).map((b) => label(b.kind)).join('、')}{' '}
                        {t('已切换')}
                      </span>
                    )}
                  </summary>
                  <div className="divide-y divide-sand-200">{other.map(renderCurrent)}</div>
                </details>
              )}
              {!bindings.some(visible) && <p className="py-3 text-sm">{t('该类别在此环境没有可切换模型。')}</p>}
            </Card>
          )}
          {tab === 'apply' && !data.loaded && !error && <p role="status">{t('正在核对模型权重与评估记录…')}</p>}
          {tab === 'apply' && data.loaded && (
            <Card className="space-y-4 text-sm">
              <h2 className="text-base font-semibold">
                {t('申请上架')} · {filter ? label(filter) : envName}
              </h2>
              {version && !target && <p role="status">
                {t('所选版本暂不符合此环境的上架条件。')}
                {!!choices.length && <Link className="text-pine-700" to={evaluate}>{t('去评估')} →</Link>}
              </p>}
              {!choices.length ? (
                <div className="space-y-3">
                  <p>{t('暂无可申请的版本。请确认本地权重有效，并通过最新独立评估。')}</p>
                  <div className="flex flex-wrap gap-4 text-pine-700">
                    <Link to={evaluate}>{t('去评估')} →</Link>
                    <Link to="/console/model-versions">{t('查看模型版本')}</Link>
                  </div>
                </div>
              ) : (
                <>
                  <label className="block">
                    {t('已通过评估的版本')}
                    <select
                      className={input}
                      disabled={disabled}
                      value={target ? version : ''}
                      onChange={(e) => {
                        setVersion(e.target.value)
                        setSlide('')
                        setNotes('')
                        setUse('research')
                        reset()
                      }}
                    >
                      <option value="">{t('请选择模型版本')}</option>
                      {choices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {label(v.kind)} · {title(v)}
                          {v.number && v.version !== v.number ? ' (' + v.version + ')' : ''}
                          {current(v.kind)?.current?.model_version_id === v.id ? ' · ' + t('正在使用') : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {target && (
                    <>
                      <div className="rounded-lg bg-sand-100 p-3">
                        <p>
                          {t('当前使用')} ·{' '}
                          {current(target.kind)?.current ? named(current(target.kind).current) : t('原始配置')}
                        </p>
                        <p className="mt-1 break-words">
                          {t('申请版本')} · {title(target)}
                        </p>
                        <Link className="text-pine-700" to={'/console/evaluations/' + target.evaluation.id}>
                          {t('查看评估结果')}
                        </Link>
                        {target.model.license && <span className="ml-3">{target.model.license}</span>}
                      </div>
                      {existing ? (
                        <Button disabled={disabled} onClick={() => showRecord(existing)}>
                          {t('继续处理已有申请')}
                        </Button>
                      ) : (
                        <>
                          <div className="grid gap-3 sm:grid-cols-2">
                            {demo && (
                              <label>
                                {t('演示切片')}
                                <select
                                  className={input}
                                  value={slide || slides[0]?.id || ''}
                                  disabled={disabled}
                                  onChange={(e) => setSlide(e.target.value)}
                                >
                                  {slides.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {slideLabel(s.title)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                            <label>
                              {t('使用范围')}
                              <select
                                className={input}
                                disabled={disabled}
                                value={use}
                                onChange={(e) => setUse(e.target.value)}
                              >
                                <option value="research">{t('科研教学')}</option>
                                <option value="commercial" disabled={!target.model.contract?.commercial_allowed}>
                                  {t('商业使用（需授权）')}
                                </option>
                              </select>
                            </label>
                          </div>
                          <label className="block">
                            {t('发布说明（选填）')}
                            <input
                              className={input}
                              maxLength={4000}
                              disabled={disabled}
                              value={notes}
                              onChange={(e) => setNotes(e.target.value)}
                            />
                          </label>
                          {demo && !slides.length && <p>{t('请先配置演示切片。')}</p>}
                          <Button
                            disabled={disabled || (demo && !slides.some((s) => s.id === (slide || slides[0]?.id)))}
                            onClick={create}
                          >
                            {t('提交上架申请')}
                          </Button>
                          <p className="text-xs text-ink-500">
                            {t('申请后需检查、审核和上架。手动切换后才会生效。')}
                          </p>
                        </>
                      )}
                    </>
                  )}
                </>
              )}
            </Card>
          )}
          {detail && (
            <Card className="space-y-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="break-all text-base font-semibold">
                  {label(detail.kind)} · {named(detail)}
                </h2>
                <span>{activeId === detail.id ? t('正在使用') : stageTitle(detail)}</span>
              </div>
              <p>
                {envName} · {t(detail.checks?.license?.intended_use === 'commercial' ? '商业使用' : '科研教学')} ·{' '}
                {formatDateTime(detail.created_at)}
              </p>
              {detail.notes && <p className="break-words">{detail.notes}</p>}
              {detail.checks?.publish_error && (
                <p role="alert" className="break-all text-coral-600">
                  {detail.checks.publish_error}
                </p>
              )}
              {detail.checks?.verified_generation && <p>{t('切换验证通过')}</p>}
              {next === 'check' && <p>{t('用保留样本检查模型能否加载并完成一次分析。')}</p>}
              {next === 'approve' && <p>{t('模型检查通过。请审核评估结果和使用授权。')}</p>}
              {next === 'list' && <p>{t('上架会再次检查模型，当前版本保持不变。')}</p>}
              {next === 'publish' && <p>{t('已上架。切换后将替换当前版本。')}</p>}
              <div className="flex flex-wrap items-center gap-4">
                {next && (
                  <Button
                    variant={next === 'rollback' ? 'secondary' : 'primary'}
                    disabled={disabled}
                    onClick={() => (next === 'check' || next === 'list' ? perform() : setConfirm(true))}
                  >
                    {t(actionText)}
                  </Button>
                )}
                <Link className="text-pine-700" to={'/console/evaluations/' + detail.evaluation_id}>
                  {t('查看评估')}
                </Link>
                {demo && activeId === detail.id && (
                  <Link className="text-pine-700" to="/#models">
                    {t('查看门户效果')}
                  </Link>
                )}
                {detail.state === 'published' && !demoOnly(detail.kind) && (
                  <Link
                    className="text-pine-700"
                    to={
                      '/console/slides?' +
                      new URLSearchParams({
                        model: detail.kind,
                        model_version_id: detail.model_version_id,
                        model_environment: environment,
                      })
                    }
                  >
                    {t('用于切片分析')}
                  </Link>
                )}
                {detail.state === 'failed' && (
                  <Button variant="secondary" disabled={disabled} onClick={() => apply(detail.kind)}>
                    {t('重新申请')}
                  </Button>
                )}
              </div>
              <details>
                <summary className="cursor-pointer text-xs text-ink-500">{t('技术记录')}</summary>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">
                  {JSON.stringify(detail, null, 2)}
                </pre>
              </details>
              <Modal open={confirm} title={t(actionText)} onClose={() => setConfirm(false)} size="sm">
                <p>
                  {envName} · {label(detail.kind)}
                </p>
                {next === 'approve' ? (
                  <p className="my-3">
                    {t('确认审核通过')} · {named(detail)}
                  </p>
                ) : (
                  <div className="my-3 space-y-2">
                    <p>
                      {t('当前使用')} · {binding?.current ? named(binding.current) : t('原始配置')}
                    </p>
                    <p>
                      {t('切换为')} ·{' '}
                      {next === 'rollback'
                        ? prior
                          ? named(prior)
                          : t(detail.previous_release_id ? '上一个发布版本' : '原始配置')
                        : named(detail)}
                    </p>
                  </div>
                )}
                <Button disabled={disabled} onClick={perform}>
                  {t('确认')}
                  {t(actionText)}
                </Button>
              </Modal>
            </Card>
          )}
          {['todo', 'history'].includes(tab) && (
            <Card className="space-y-2 text-sm">
              <h2 className="font-semibold">{t(tab === 'todo' ? '待处理申请' : '发布记录')}</h2>
              {!rows.length && (
                <p className="py-4 text-ink-500">
                  {t(tab === 'todo' ? '当前没有待处理的申请。' : '暂无发布记录。')}
                </p>
              )}
              {rows.map((r) => (
                <button
                  key={r.id}
                  disabled={disabled}
                  onClick={() => showRecord(r)}
                  className={
                    'flex w-full flex-wrap items-center gap-3 rounded-lg border-b border-sand-200 p-3 text-left ' +
                    (r.id === selected ? 'bg-pine-50' : 'hover:bg-sand-100')
                  }
                >
                  <span className="min-w-0 flex-1 basis-48 break-words">
                    {label(r.kind)} · {named(r)}
                  </span>
                  <span className="text-xs text-ink-500">{formatDateTime(r.created_at)}</span>
                  <span className="text-pine-700">
                    {current(r.kind)?.current?.release_id === r.id ? t('正在使用') : stageTitle(r)} ›
                  </span>
                </button>
              ))}
            </Card>
          )}
        </>
      )}
    </div>
  )
}
