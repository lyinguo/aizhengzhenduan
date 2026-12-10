/** 数据集管理：筛选、创建、编辑、删除与详情（样本/分布/工具）。 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw, Search } from 'lucide-react'
import { api } from '../../lib/api'
import {
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  SectionTitle,
  Select,
  Spinner,
  Textarea,
  pushToast,
} from '../../components/ui'
import DatasetDetail from '../../components/console/data-DatasetDetail'
import DatasetTable from '../../components/console/data-DatasetTable'
import { errorText } from '../../components/console/data-format'
import {
  TASK_TYPE_LABEL,
  type DatasetSummary,
  type ProjectItem,
} from '../../components/console/data-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const TASK_OPTIONS = ['classification', 'segmentation', 'embedding']

interface DatasetForm {
  name: string
  description: string
  task_type: string
  project_id: string
}

const EMPTY_FORM: DatasetForm = {
  name: '',
  description: '',
  task_type: 'classification',
  project_id: '',
}

export default function DatasetsPage() {
  useI18n()
  const [projects, setProjects] = useState<ProjectItem[]>([])
  const [projectFilter, setProjectFilter] = useState('')
  const [taskFilter, setTaskFilter] = useState('')
  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [datasets, setDatasets] = useState<DatasetSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState<DatasetForm>(EMPTY_FORM)
  const [editTarget, setEditTarget] = useState<DatasetSummary | null>(null)
  const [editForm, setEditForm] = useState({ name: '', description: '' })
  const [deleteTarget, setDeleteTarget] = useState<DatasetSummary | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api
      .get<{ items: ProjectItem[] }>('/projects')
      .then((res) => setProjects(res.items))
      .catch(() => setProjects([]))
  }, [])

  const loadDatasets = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ items: DatasetSummary[]; total: number }>('/datasets', {
        project_id: projectFilter || undefined,
        task_type: taskFilter || undefined,
        q: appliedKeyword || undefined,
      })
      setDatasets(res.items)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [projectFilter, taskFilter, appliedKeyword])

  useEffect(() => {
    void loadDatasets()
  }, [loadDatasets])

  const projectNames = useMemo(() => {
    const map: Record<string, string> = {}
    projects.forEach((project) => {
      map[project.id] = project.name
    })
    return map
  }, [projects])

  const writableProjects = useMemo(
    () => projects.filter((project) => project.role !== 'observer'),
    [projects],
  )

  const canWrite = useCallback(
    (dataset: DatasetSummary) => {
      if (!dataset.project_id) return true
      const project = projects.find((item) => item.id === dataset.project_id)
      return project ? project.role !== 'observer' : true
    },
    [projects],
  )

  const submitCreate = async () => {
    if (!createForm.name.trim()) {
      pushToast('请填写数据集名称', 'error')
      return
    }
    setSaving(true)
    try {
      await api.post('/datasets', {
        name: createForm.name.trim(),
        description: createForm.description.trim() || null,
        task_type: createForm.task_type,
        project_id: createForm.project_id || null,
      })
      pushToast('数据集已创建', 'success')
      setCreateOpen(false)
      setCreateForm(EMPTY_FORM)
      void loadDatasets()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setSaving(false)
    }
  }

  const submitEdit = async () => {
    if (!editTarget) return
    if (!editForm.name.trim()) {
      pushToast('数据集名称不能为空', 'error')
      return
    }
    setSaving(true)
    try {
      await api.patch(`/datasets/${editTarget.id}`, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || null,
      })
      pushToast('数据集已更新', 'success')
      setEditTarget(null)
      void loadDatasets()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setSaving(true)
    try {
      await api.del(`/datasets/${deleteTarget.id}`)
      pushToast(`数据集「${deleteTarget.name}」已删除`, 'success')
      setDeleteTarget(null)
      if (detailId === deleteTarget.id) setDetailId(null)
      void loadDatasets()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <SectionTitle
          eyebrow="Datasets"
          title={t("数据集")}
          description={t("管理图块数据集：上传样本、生成样例、重新划分与导出清单。")}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            icon={<RefreshCw className="h-4 w-4" />}
            onClick={() => void loadDatasets()}
          >
            {t("刷新")}</Button>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>
            {t("新建数据集")}</Button>
        </div>
      </div>

      <Card className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.6fr]">
          <Field label={t("项目")}>
            <Select value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}>
              <option value="">{t("全部项目")}</option>
              {t(projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {t(project.name)}
                </option>
              )))}
            </Select>
          </Field>
          <Field label={t("任务类型")}>
            <Select value={taskFilter} onChange={(event) => setTaskFilter(event.target.value)}>
              <option value="">{t("全部类型")}</option>
              {t(TASK_OPTIONS.map((task) => (
                <option key={task} value={task}>
                  {t(TASK_TYPE_LABEL[task] ?? task)}
                </option>
              )))}
            </Select>
          </Field>
          <Field label={t("搜索")}>
            <div className="flex gap-2">
              <Input
                value={keyword}
                placeholder={t("按数据集名称搜索")}
                onChange={(event) => setKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') setAppliedKeyword(keyword.trim())
                }}
              />
              <Button
                variant="secondary"
                icon={<Search className="h-4 w-4" />}
                onClick={() => setAppliedKeyword(keyword.trim())}
              >
                {t("搜索")}</Button>
            </div>
          </Field>
        </div>

        {t(loading ? (
          <Spinner label={t("正在加载数据集…")} />
        ) : error ? (
          <ErrorNotice error={error} onRetry={() => void loadDatasets()} />
        ) : datasets.length === 0 ? (
          <EmptyState
            title={t("还没有数据集")}
            description={t("新建一个数据集，然后上传样本或生成样例数据。")}
            action={
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                {t("新建数据集")}</Button>
            }
          />
        ) : (
          <DatasetTable
            datasets={datasets}
            projectNames={projectNames}
            canWrite={canWrite}
            onSelect={(dataset) => setDetailId(dataset.id)}
            onEdit={(dataset) => {
              setEditTarget(dataset)
              setEditForm({ name: dataset.name, description: dataset.description ?? '' })
            }}
            onDelete={(dataset) => setDeleteTarget(dataset)}
          />
        ))}
      </Card>

      <DatasetDetail
        datasetId={detailId}
        open={Boolean(detailId)}
        onClose={() => setDetailId(null)}
        onChanged={() => void loadDatasets()}
      />

      <Modal
        open={createOpen}
        title={t("新建数据集")}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              {t("取消")}</Button>
            <Button loading={saving} onClick={submitCreate}>
              {t("创建")}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label={t("名称")} required>
            <Input
              value={createForm.name}
              placeholder={t("例如 肺腺癌图块分类")}
              onChange={(event) =>
                setCreateForm((prev) => ({ ...prev, name: event.target.value }))
              }
            />
          </Field>
          <Field label={t("任务类型")}>
            <Select
              value={createForm.task_type}
              onChange={(event) =>
                setCreateForm((prev) => ({ ...prev, task_type: event.target.value }))
              }
            >
              {t(TASK_OPTIONS.map((task) => (
                <option key={task} value={task}>
                  {t(TASK_TYPE_LABEL[task] ?? task)}
                </option>
              )))}
            </Select>
          </Field>
          <Field label={t("归属项目")} hint="留空表示不归属任何项目，所有登录用户可见">
            <Select
              value={createForm.project_id}
              onChange={(event) =>
                setCreateForm((prev) => ({ ...prev, project_id: event.target.value }))
              }
            >
              <option value="">{t("不归属项目")}</option>
              {t(writableProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {t(project.name)}
                </option>
              )))}
            </Select>
          </Field>
          <Field label={t("描述")}>
            <Textarea
              value={createForm.description}
              placeholder={t("可选：数据来源、标注方式等")}
              onChange={(event) =>
                setCreateForm((prev) => ({ ...prev, description: event.target.value }))
              }
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(editTarget)}
        title={t("编辑数据集")}
        onClose={() => setEditTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditTarget(null)}>
              {t("取消")}</Button>
            <Button loading={saving} onClick={submitEdit}>
              {t("保存")}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label={t("名称")} required>
            <Input
              value={editForm.name}
              onChange={(event) =>
                setEditForm((prev) => ({ ...prev, name: event.target.value }))
              }
            />
          </Field>
          <Field label={t("描述")}>
            <Textarea
              value={editForm.description}
              onChange={(event) =>
                setEditForm((prev) => ({ ...prev, description: event.target.value }))
              }
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title={t("确认删除数据集")}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              {t("取消")}</Button>
            <Button variant="danger" loading={saving} onClick={confirmDelete}>
              {t("确认删除")}</Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-500">
          {t("将删除数据集「")}{t(deleteTarget?.name)}{t("」及其全部")}{t(' ')}
          <span className="font-mono tabular-nums">{t(deleteTarget?.item_count ?? 0)}</span>{t(' ')}
          {t("个样本，磁盘上的样本文件也会一并清理，且无法恢复。")}</p>
      </Modal>
    </div>
  )
}
