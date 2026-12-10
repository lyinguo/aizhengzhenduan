/** 推理服务：部署列表、健康检查、停止、删除与在线试用。 */
import { useCallback, useEffect, useState } from 'react'
import { HeartPulse, RefreshCw, Send, Square, Trash2 } from 'lucide-react'
import { api } from '../../lib/api'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Modal,
  Spinner,
  pushToast,
} from '../ui'
import { errorText, formatDateTime, formatPercent } from './data-format'
import StateBadge from './data-StateBadge'
import type { DeploymentItem, PredictResult } from './model-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


function healthText(health: Record<string, unknown>): string {
  if (!health || Object.keys(health).length === 0) return '未检查'
  if (health.healthy === true) return '通过'
  if (typeof health.reason === 'string' && health.reason) return health.reason
  return '未通过'
}

export default function Deployments() {
  useI18n()
  const [items, setItems] = useState<DeploymentItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [stopTarget, setStopTarget] = useState<DeploymentItem | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DeploymentItem | null>(null)

  const [trialTarget, setTrialTarget] = useState<DeploymentItem | null>(null)
  const [trialFile, setTrialFile] = useState<File | null>(null)
  const [trialPreview, setTrialPreview] = useState<string | null>(null)
  const [predicting, setPredicting] = useState(false)
  const [result, setResult] = useState<PredictResult | null>(null)
  const [trialError, setTrialError] = useState<unknown>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ items: DeploymentItem[] }>('/models/deployments')
      setItems(res.items)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!trialFile) {
      setTrialPreview(null)
      return
    }
    const url = URL.createObjectURL(trialFile)
    setTrialPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [trialFile])

  const refreshHealth = async (deployment: DeploymentItem) => {
    setBusyId(deployment.id)
    try {
      const res = await api.post<DeploymentItem>(
        `/models/deployments/${deployment.id}/health`,
      )
      pushToast(res.state === 'healthy' ? '健康检查通过' : '健康检查未通过', res.state === 'healthy' ? 'success' : 'error')
      await load()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const confirmStop = async () => {
    if (!stopTarget) return
    setBusyId(stopTarget.id)
    try {
      await api.post(`/models/deployments/${stopTarget.id}/stop`)
      pushToast('推理服务已停止', 'success')
      setStopTarget(null)
      await load()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusyId(deleteTarget.id)
    try {
      await api.del(`/models/deployments/${deleteTarget.id}`)
      pushToast('推理服务已删除', 'success')
      setDeleteTarget(null)
      await load()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const openTrial = (deployment: DeploymentItem) => {
    setTrialTarget(deployment)
    setTrialFile(null)
    setResult(null)
    setTrialError(null)
  }

  const runPredict = async () => {
    if (!trialTarget || !trialFile) {
      pushToast('请先选择一张图片', 'error')
      return
    }
    const form = new FormData()
    form.append('file', trialFile)
    setPredicting(true)
    setTrialError(null)
    try {
      const res = await api.post<PredictResult>(
        `/models/deployments/${trialTarget.id}/predict`,
        form,
      )
      setResult(res)
    } catch (err) {
      setTrialError(err)
    } finally {
      setPredicting(false)
    }
  }

  const topResult = result?.results?.[0]
  const probabilities = topResult
    ? Object.entries(topResult.probabilities).sort((a, b) => b[1] - a[1])
    : []

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t("推理服务")}</h2>
          <p className="mt-1 text-sm text-ink-500">
            {t("管理已部署的模型版本，支持健康检查、停止、删除与在线试用。")}</p>
        </div>
        <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={load}>
          {t("刷新")}</Button>
      </div>

      <Card>
        {t(loading ? (
          <Spinner label={t("正在加载推理服务…")} />
        ) : error ? (
          <ErrorNotice error={error} onRetry={load} />
        ) : items.length === 0 ? (
          <EmptyState
            title={t("还没有推理服务")}
            description={t("在训练台完成训练后，点击「部署为推理服务」即可创建。")}
          />
        ) : (
          <>
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[900px] text-sm">
                <thead>
                  <tr className="border-b border-sand-300/70 text-left text-xs uppercase tracking-wide text-ink-400">
                    <th className="py-2 pr-3 font-medium">{t("服务")}</th>
                    <th className="px-3 py-2 font-medium">{t("模型版本")}</th>
                    <th className="px-3 py-2 font-medium">{t("端点")}</th>
                    <th className="px-3 py-2 font-medium">{t("状态")}</th>
                    <th className="px-3 py-2 font-medium">{t("设备")}</th>
                    <th className="px-3 py-2 font-medium">{t("健康检查")}</th>
                    <th className="px-3 py-2 font-medium">{t("最近检查")}</th>
                    <th className="py-2 pl-3 text-right font-medium">{t("操作")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sand-200">
                  {t(items.map((deployment) => (
                    <tr key={deployment.id} className="align-top hover:bg-sand-100/70">
                      <td className="py-3 pr-3">
                        <p className="font-medium text-ink">{t(deployment.name)}</p>
                        <p className="font-mono text-[11px] text-ink-300">{t(deployment.id)}</p>
                      </td>
                      <td className="px-3 py-3 text-ink-500">
                        {t(deployment.model_name ?? '—')}
                        <span className="ml-1 font-mono text-xs text-ink-400">
                          {t(deployment.version ?? '')}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <p
                          className="max-w-[240px] truncate font-mono text-xs text-ink-500"
                          title={t(deployment.endpoint)}
                        >
                          {t(deployment.endpoint)}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <StateBadge state={deployment.state} />
                      </td>
                      <td className="px-3 py-3 font-mono text-xs uppercase text-ink-500">
                        {t(deployment.device)}
                      </td>
                      <td className="px-3 py-3 text-xs text-ink-500">
                        {t(healthText(deployment.health))}
                      </td>
                      <td className="px-3 py-3 font-mono text-xs tabular-nums text-ink-400">
                        {t(formatDateTime(deployment.last_health_at))}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busyId === deployment.id}
                            icon={<HeartPulse className="h-3.5 w-3.5" />}
                            onClick={() => refreshHealth(deployment)}
                          >
                            {t("健康检查")}</Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={deployment.state !== 'healthy'}
                            icon={<Send className="h-3.5 w-3.5" />}
                            onClick={() => openTrial(deployment)}
                          >
                            {t("在线试用")}</Button>
                          {t(deployment.state !== 'stopped' ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Square className="h-3.5 w-3.5" />}
                              onClick={() => setStopTarget(deployment)}
                            >
                              {t("停止")}</Button>
                          ) : null)}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-coral-600 hover:text-coral-600"
                            icon={<Trash2 className="h-3.5 w-3.5" />}
                            onClick={() => setDeleteTarget(deployment)}
                          >
                            {t("删除")}</Button>
                        </div>
                      </td>
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>

            <div className="space-y-3 lg:hidden">
              {t(items.map((deployment) => (
                <div
                  key={deployment.id}
                  className="rounded-2xl border border-sand-300/70 bg-white/80 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink">{t(deployment.name)}</p>
                      <p className="mt-1 text-xs text-ink-400">
                        {t(deployment.model_name ?? '—')} {t(deployment.version ?? '')}
                      </p>
                    </div>
                    <StateBadge state={deployment.state} />
                  </div>
                  <p className="mt-2 truncate font-mono text-xs text-ink-500">
                    {t(deployment.endpoint)}
                  </p>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-ink-500">
                    <div>
                      <dt className="text-ink-300">{t("设备")}</dt>
                      <dd className="font-mono uppercase">{t(deployment.device)}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-300">{t("健康检查")}</dt>
                      <dd>{t(healthText(deployment.health))}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-ink-300">{t("最近检查")}</dt>
                      <dd className="font-mono tabular-nums">
                        {t(formatDateTime(deployment.last_health_at))}
                      </dd>
                    </div>
                  </dl>
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={busyId === deployment.id}
                      onClick={() => refreshHealth(deployment)}
                    >
                      {t("健康检查")}</Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={deployment.state !== 'healthy'}
                      onClick={() => openTrial(deployment)}
                    >
                      {t("在线试用")}</Button>
                    {t(deployment.state !== 'stopped' ? (
                      <Button size="sm" variant="ghost" onClick={() => setStopTarget(deployment)}>
                        {t("停止")}</Button>
                    ) : null)}
                    <Button size="sm" variant="accent" onClick={() => setDeleteTarget(deployment)}>
                      {t("删除")}</Button>
                  </div>
                </div>
              )))}
            </div>
          </>
        ))}
      </Card>

      <Modal
        open={Boolean(trialTarget)}
        size="lg"
        title={t(trialTarget ? `在线试用 · ${trialTarget.name}` : '在线试用')}
        onClose={() => setTrialTarget(null)}
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
            <div className="flex aspect-square items-center justify-center overflow-hidden rounded-xl border border-sand-300/70 bg-sand-200">
              {t(trialPreview ? (
                <img src={trialPreview} alt={t("待预测图片")} className="h-full w-full object-cover" />
              ) : (
                <span className="text-xs text-ink-400">{t("预览")}</span>
              ))}
            </div>
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-ink-500">
                {t("上传一张图块图片，服务会返回预测类别、置信度与各类别概率。")}</p>
              <input
                type="file"
                accept="image/*"
                className="block w-full text-xs text-ink-500 file:mr-3 file:rounded-lg file:border-0 file:bg-sand-200 file:px-3 file:py-2 file:text-xs file:font-medium file:text-ink"
                onChange={(event) => {
                  setTrialFile(event.target.files?.[0] ?? null)
                  setResult(null)
                  setTrialError(null)
                }}
              />
              <Button
                size="sm"
                icon={<Send className="h-4 w-4" />}
                loading={predicting}
                onClick={runPredict}
              >
                {t("推理")}</Button>
              {t(trialError ? <ErrorNotice error={trialError} /> : null)}
            </div>
          </div>

          {t(topResult ? (
            <div className="space-y-3 rounded-2xl border border-sand-300/70 bg-white/80 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge tone="pine">{t(topResult.label)}</Badge>
                  <span className="font-mono text-sm tabular-nums text-ink">
                    {t("置信度")}{t(formatPercent(topResult.confidence, 2))}
                  </span>
                </div>
                <span className="font-mono text-xs tabular-nums text-ink-400">
                  {t("耗时")}{t(result?.latency_ms)} ms
                </span>
              </div>
              <div className="space-y-2">
                {t(probabilities.map(([label, probability]) => (
                  <div key={label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-ink">{t(label)}</span>
                      <span className="font-mono tabular-nums text-ink-400">
                        {t(formatPercent(probability, 2))}
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                      <div
                        className="h-full rounded-full bg-pine-600"
                        style={{ width: `${Math.max(1, Math.round(probability * 100))}%` }}
                      />
                    </div>
                  </div>
                )))}
              </div>
            </div>
          ) : null)}
        </div>
      </Modal>

      <Modal
        open={Boolean(stopTarget)}
        title={t("确认停止服务")}
        onClose={() => setStopTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setStopTarget(null)}>
              {t("取消")}</Button>
            <Button
              variant="danger"
              loading={busyId === stopTarget?.id}
              onClick={confirmStop}
            >
              {t("确认停止")}</Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-500">
          {t("停止后服务「")}{t(stopTarget?.name)}{t("」将无法推理，需要重新部署才能恢复。")}</p>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title={t("确认删除服务")}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              {t("取消")}</Button>
            <Button
              variant="danger"
              loading={busyId === deleteTarget?.id}
              onClick={confirmDelete}
            >
              {t("确认删除")}</Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-500">
          {t("将删除推理服务「")}{t(deleteTarget?.name)}{t("」及其健康检查记录，模型版本与权重文件会保留。")}</p>
      </Modal>
    </div>
  )
}
