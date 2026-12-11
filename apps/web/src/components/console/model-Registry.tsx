/** 模型注册表：模型与版本列表、注册模型、登记版本。 */
import { useCallback, useEffect, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { api } from '../../lib/api'
import { licenseDisplayValue } from '../../lib/technicalText'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
  Textarea,
  pushToast,
} from '../ui'
import { errorText, formatDateTime, formatMetric } from './data-format'
import StateBadge from './data-StateBadge'
import { TASK_LABEL, pickMetric, type ModelItem } from './model-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const MODEL_TASKS = ['classification', 'segmentation', 'embedding', 'instance', 'image-to-image']

const SOURCE_LABEL: Record<string, string> = {
  pretrained: '预训练',
  trained: '训练产出',
}

interface ModelForm {
  key: string
  name: string
  task: string
  framework: string
  source_repo: string
  source_url: string
  license: string
  description: string
  is_pretrained: boolean
  trainable: boolean
}

const EMPTY_MODEL_FORM: ModelForm = {
  key: '',
  name: '',
  task: 'classification',
  framework: 'pytorch',
  source_repo: '',
  source_url: '',
  license: '',
  description: '',
  is_pretrained: true,
  trainable: false,
}

interface VersionForm {
  version: string
  source: string
  weights_path: string
  notes: string
  params_json: string
  metrics_json: string
}

const EMPTY_VERSION_FORM: VersionForm = {
  version: '',
  source: 'pretrained',
  weights_path: '',
  notes: '',
  params_json: '',
  metrics_json: '',
}

function parseJsonField(text: string, label: string): Record<string, unknown> | null {
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      pushToast(`${label} 需要是 JSON 对象`, 'error')
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    pushToast(`${label} 不是合法的 JSON`, 'error')
    return null
  }
}

export default function ModelRegistry({ isAdmin }: { isAdmin: boolean }) {
  useI18n()
  const [models, setModels] = useState<ModelItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [registerOpen, setRegisterOpen] = useState(false)
  const [modelForm, setModelForm] = useState<ModelForm>(EMPTY_MODEL_FORM)
  const [versionTarget, setVersionTarget] = useState<ModelItem | null>(null)
  const [versionForm, setVersionForm] = useState<VersionForm>(EMPTY_VERSION_FORM)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ items: ModelItem[] }>('/models')
      setModels(res.items)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const submitRegister = async () => {
    if (!modelForm.key.trim() || !modelForm.name.trim()) {
      pushToast('请填写模型 key 与名称', 'error')
      return
    }
    setSaving(true)
    try {
      await api.post('/models', {
        key: modelForm.key.trim(),
        name: modelForm.name.trim(),
        task: modelForm.task,
        framework: modelForm.framework.trim() || 'pytorch',
        source_repo: modelForm.source_repo.trim() || null,
        source_url: modelForm.source_url.trim() || null,
        license: modelForm.license.trim() || null,
        description: modelForm.description.trim() || null,
        is_pretrained: modelForm.is_pretrained,
        trainable: modelForm.trainable,
      })
      pushToast('模型已注册', 'success')
      setRegisterOpen(false)
      setModelForm(EMPTY_MODEL_FORM)
      void load()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setSaving(false)
    }
  }

  const submitVersion = async () => {
    if (!versionTarget) return
    if (!versionForm.version.trim()) {
      pushToast('请填写版本号', 'error')
      return
    }
    const params = parseJsonField(versionForm.params_json, '参数 JSON')
    if (params === null) return
    const metrics = parseJsonField(versionForm.metrics_json, '指标 JSON')
    if (metrics === null) return
    setSaving(true)
    try {
      await api.post(`/models/${versionTarget.id}/versions`, {
        version: versionForm.version.trim(),
        source: versionForm.source,
        weights_path: versionForm.weights_path.trim() || null,
        params_json: params,
        metrics_json: metrics,
        notes: versionForm.notes.trim() || null,
      })
      pushToast('版本已登记', 'success')
      setVersionTarget(null)
      setVersionForm(EMPTY_VERSION_FORM)
      void load()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t("模型注册表")}</h2>
          <p className="mt-1 text-sm text-ink-500">
            {t("管理模型元信息与版本，版本指标用于对比与部署选择。")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={load}>
            {t("刷新")}</Button>
          {t(isAdmin ? (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setRegisterOpen(true)}>
              {t("注册模型")}</Button>
          ) : null)}
        </div>
      </div>

      {t(loading ? (
        <Spinner label={t("正在加载模型…")} />
      ) : error ? (
        <ErrorNotice error={error} onRetry={load} />
      ) : models.length === 0 ? (
        <EmptyState title={t("还没有模型")} description={t("管理员可以注册模型并登记版本。")} />
      ) : (
        <div className="space-y-4">
          {t(models.map((model) => (
            <Card key={model.id} className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-ink">{model.name}</h3>
                    <Badge tone="neutral">{t(TASK_LABEL[model.task] ?? model.task)}</Badge>
                    {t(model.trainable ? (
                      <Badge tone="pine">{t("可训练")}</Badge>
                    ) : (
                      <Badge tone="neutral">{t("仅推理")}</Badge>
                    ))}
                    {model.versions.some(version => version.runtime?.available) ? <Badge tone="pine">{t('专用分析已接入')}</Badge> : null}
                    {t(model.has_healthy_deployment ? <Badge tone="teal">{t("已部署")}</Badge> : null)}
                  </div>
                  <p className="mt-1 font-mono text-xs text-ink-400">
                    {model.key} · {model.framework} · {model.id}
                  </p>
                  {t(model.description ? (
                    <p className="mt-2 max-w-3xl text-xs leading-relaxed text-ink-500">
                      {t(model.description)}
                    </p>
                  ) : null)}
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-400">
                    <span>{t("来源仓库：")}{model.source_repo || '—'}</span>
                    {model.source_url && /^https?:\/\//i.test(model.source_url) ? <a className="underline" href={model.source_url} target="_blank" rel="noreferrer">{t('查看模型来源')}</a> : null}
                    <span>{t("许可证：")}{licenseDisplayValue(model.license, t)}</span>
                    <span className="font-mono">{t("创建于")}{t(formatDateTime(model.created_at))}</span>
                  </div>
                </div>
                {t(isAdmin ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setVersionTarget(model)
                      setVersionForm(EMPTY_VERSION_FORM)
                    }}
                  >
                    {t("登记版本")}</Button>
                ) : null)}
              </div>

              {t(model.versions.length === 0 ? (
                <p className="text-xs text-ink-400">{t("暂无版本。")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-sm">
                    <thead>
                      <tr className="border-b border-sand-300/70 text-left text-xs uppercase tracking-wide text-ink-400">
                        <th className="py-2 pr-3 font-medium">{t("版本")}</th>
                        <th className="px-3 py-2 font-medium">{t("来源")}</th>
                        <th className="px-3 py-2 font-medium">{t("状态")}</th>
                        <th className="px-3 py-2 font-medium">{t("准确率")}</th>
                        <th className="px-3 py-2 font-medium">{t("宏 F1")}</th>
                        <th className="px-3 py-2 font-medium">AUC</th>
                        <th className="py-2 pl-3 text-right font-medium">{t("创建时间")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-sand-200">
                      {t(model.versions.map((version) => (
                        <tr key={version.id}>
                          <td className="py-2 pr-3">
                            <p className="font-mono text-ink">{version.version}</p>
                            {version.training_data?.demo_only ? <p className="text-xs text-coral-600">{t('样例训练指标，不代表真实病理性能')} · {t(version.training_data.name || '—')}</p> : null}
                            {version.weights_sha256 ? <p className="font-mono text-[11px] text-ink-400" title={version.weights_sha256}>SHA256 {version.weights_sha256.slice(0, 16)}…</p> : null}
                            {version.runtime ? <div className="mt-1 space-y-1 text-xs">
                              <Badge tone={version.runtime.available ? 'pine' : 'coral'}>{t(version.runtime.available ? '专用分析可调用' : '专用分析不可用')}</Badge>
                              <p>{t(version.runtime.last_inference_job ? '已有真实推理记录' : '尚无匹配推理记录')}{version.runtime.last_inference_job ? ` · ${version.runtime.last_inference_job.slice(0, 8)}` : ''}</p>
                              <p className="text-ink-400">{t(version.runtime.verification === 'weights-sha256' ? '权重SHA256已核验' : version.runtime.verification === 'service-identity' ? '专用服务标识匹配' : '运行资源检查未通过')}</p>
                            </div> : null}
                            {t(version.weights_path ? (
                              <p
                                className="max-w-[220px] truncate font-mono text-[11px] text-ink-300"
                                title={version.weights_path}
                              >
                                {version.weights_path}
                              </p>
                            ) : null)}
                          </td>
                          <td className="px-3 py-2 text-ink-500">
                            {t(SOURCE_LABEL[version.source] ?? version.source)}
                          </td>
                          <td className="px-3 py-2">
                            <StateBadge state={version.status} />
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-ink-500">
                            {t(formatMetric(pickMetric(version.metrics, 'accuracy')))}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-ink-500">
                            {t(formatMetric(pickMetric(version.metrics, 'macro_f1')))}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-ink-500">
                            {t(formatMetric(pickMetric(version.metrics, 'auc')))}
                          </td>
                          <td className="py-2 pl-3 text-right font-mono text-xs tabular-nums text-ink-400">
                            {t(formatDateTime(version.created_at))}
                          </td>
                        </tr>
                      )))}
                    </tbody>
                  </table>
                </div>
              ))}
            </Card>
          )))}
        </div>
      ))}

      <Modal
        open={registerOpen}
        size="lg"
        title={t("注册模型")}
        onClose={() => setRegisterOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRegisterOpen(false)}>
              {t("取消")}</Button>
            <Button loading={saving} onClick={submitRegister}>
              {t("注册")}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("模型 key")} required hint="唯一标识，例如 resnet18-patch">
              <Input
                value={modelForm.key}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, key: event.target.value }))
                }
              />
            </Field>
            <Field label={t("名称")} required>
              <Input
                value={modelForm.name}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, name: event.target.value }))
                }
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("任务类型")}>
              <Select
                value={modelForm.task}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, task: event.target.value }))
                }
              >
                {t(MODEL_TASKS.map((task) => (
                  <option key={task} value={task}>
                    {t(TASK_LABEL[task] ?? task)}
                  </option>
                )))}
              </Select>
            </Field>
            <Field label={t("框架")}>
              <Input
                value={modelForm.framework}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, framework: event.target.value }))
                }
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("来源仓库")}>
              <Input
                value={modelForm.source_repo}
                placeholder={t("例如 facebookresearch/segment-anything")}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, source_repo: event.target.value }))
                }
              />
            </Field>
            <Field label={t("来源链接")}>
              <Input
                value={modelForm.source_url}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, source_url: event.target.value }))
                }
              />
            </Field>
            <Field label={t("许可证")}>
              <Input
                value={modelForm.license}
                placeholder={t("例如 Apache-2.0")}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, license: event.target.value }))
                }
              />
            </Field>
          </div>
          <Field label={t("描述")}>
            <Textarea
              value={modelForm.description}
              onChange={(event) =>
                setModelForm((prev) => ({ ...prev, description: event.target.value }))
              }
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-sand-300/70 bg-white px-3 py-2">
              <input
                type="checkbox"
                checked={modelForm.is_pretrained}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, is_pretrained: event.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-pine-600"
              />
              <span>
                <span className="block text-sm text-ink">{t("预训练模型")}</span>
                <span className="block text-xs text-ink-400">{t("来自开源权重")}</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-sand-300/70 bg-white px-3 py-2">
              <input
                type="checkbox"
                checked={modelForm.trainable}
                onChange={(event) =>
                  setModelForm((prev) => ({ ...prev, trainable: event.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-pine-600"
              />
              <span>
                <span className="block text-sm text-ink">{t("可在训练台训练")}</span>
                <span className="block text-xs text-ink-400">{t("训练台只列出可训练模型")}</span>
              </span>
            </label>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(versionTarget)}
        size="lg"
        title={t(versionTarget ? `登记版本 · ${versionTarget.name}` : '登记版本')}
        onClose={() => setVersionTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setVersionTarget(null)}>
              {t("取消")}</Button>
            <Button loading={saving} onClick={submitVersion}>
              {t("登记")}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("版本号")} required hint="同一模型内唯一">
              <Input
                value={versionForm.version}
                placeholder={t("例如 v1.0.0")}
                onChange={(event) =>
                  setVersionForm((prev) => ({ ...prev, version: event.target.value }))
                }
              />
            </Field>
            <Field label={t("来源")}>
              <Select
                value={versionForm.source}
                onChange={(event) =>
                  setVersionForm((prev) => ({ ...prev, source: event.target.value }))
                }
              >
                <option value="pretrained">{t("预训练")}</option>
                <option value="trained">{t("训练产出")}</option>
              </Select>
            </Field>
          </div>
          <Field label={t("权重路径")} hint="服务端可访问的权重文件路径，可留空">
            <Input
              value={versionForm.weights_path}
              onChange={(event) =>
                setVersionForm((prev) => ({ ...prev, weights_path: event.target.value }))
              }
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("参数 JSON")} hint='例如 {"arch":"resnet18","labels":["a","b"]}'>
              <Textarea
                value={versionForm.params_json}
                onChange={(event) =>
                  setVersionForm((prev) => ({ ...prev, params_json: event.target.value }))
                }
              />
            </Field>
            <Field label={t("指标 JSON")} hint='例如 {"accuracy":0.92}'>
              <Textarea
                value={versionForm.metrics_json}
                onChange={(event) =>
                  setVersionForm((prev) => ({ ...prev, metrics_json: event.target.value }))
                }
              />
            </Field>
          </div>
          <Field label={t("备注")}>
            <Input
              value={versionForm.notes}
              onChange={(event) =>
                setVersionForm((prev) => ({ ...prev, notes: event.target.value }))
              }
            />
          </Field>
        </div>
      </Modal>
    </div>
  )
}
