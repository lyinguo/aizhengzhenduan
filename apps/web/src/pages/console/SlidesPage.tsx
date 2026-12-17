/** 切片库：项目切换、搜索/状态筛选、缩略图列表、分片续传上传与归档。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate,useSearchParams } from 'react-router-dom'
import { ChevronLeft, ChevronRight, RefreshCw, Search, Upload } from 'lucide-react'
import { ConsolePageHeader } from '../../components/console/ConsolePageHeader'
import { api } from '../../lib/api'
import {
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
  pushToast,
} from '../../components/ui'
import SlideTable from '../../components/console/data-SlideTable'
import SlideUploader from '../../components/console/data-SlideUploader'
import { errorText } from '../../components/console/data-format'
import type { ProjectItem, SlideItem, SlideListResponse } from '../../components/console/data-types'
import { slideLabel } from '../../lib/clinicalPresentation'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const LIMIT = 12

const STATE_OPTIONS = [
  { value: '', label: '全部状态（不含归档）' },
  { value: 'ready', label: '就绪' },
  { value: 'validating', label: '校验中' },
  { value: 'failed', label: '失败' },
  { value: 'archived', label: '已归档' },
]

const ROLE_LABEL: Record<string, string> = {
  admin: '管理员',
  researcher: '研究员',
  observer: '观察者',
}

export default function SlidesPage() {
  useI18n()
  const navigate = useNavigate()
  const [search]=useSearchParams()
  const requestedProject = search.get('project')
  const initialProject = (items: ProjectItem[]) => items.find(p => p.id === requestedProject)
    ?? items.find(p => p.slide_count > 0) ?? items[0]
  const [projects, setProjects] = useState<ProjectItem[]>(() => api.recent?.('/projects')?.items ?? [])
  const [projectId, setProjectId] = useState(() => initialProject(projects)?.id ?? '')
  const latestRequest = useRef(0)
  const selection = useRef('')
  const [projectsError, setProjectsError] = useState<unknown>(null)
  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [stateFilter, setStateFilter] = useState('')
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<SlideListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState<SlideItem | null>(null)
  const [archiving, setArchiving] = useState(false)

  useEffect(() => {
    let active = true
    selection.current = ''
    api
      .get<{ items: ProjectItem[] }>('/projects')
      .then((res) => {
        if (!active) return
        setProjects(res.items)
        setProjectId(res.items.find(p => p.id === selection.current)?.id ?? initialProject(res.items)?.id ?? '')
      })
      .catch((err) => { if (active) setProjectsError(err) })
    return () => { active = false }
  }, [requestedProject])

  const loadSlides = useCallback(
    async (silent = false) => {
      const request = ++latestRequest.current
      if (!projectId) {
        setData(null)
        setLoading(false)
        return
      }
      if (!silent) {
        const cached = api.recent?.<SlideListResponse>(`/projects/${projectId}/slides`, {
          q: appliedKeyword || undefined, state: stateFilter || undefined, limit: LIMIT, offset,
        })
        setData(cached ?? null)
        setLoading(!cached)
        setError(null)
      }
      try {
        const res = await api.get<SlideListResponse>(`/projects/${projectId}/slides`, {
          q: appliedKeyword || undefined,
          state: stateFilter || undefined,
          limit: LIMIT,
          offset,
        })
        if (request !== latestRequest.current) return
        if (offset > 0 && offset >= res.total) {
          setOffset(Math.max(0, Math.ceil(res.total / LIMIT) - 1) * LIMIT)
          return
        }
        setData(res)
        setError(null)
      } catch (err) {
        if (request === latestRequest.current && !silent) setError(err)
      } finally {
        if (request === latestRequest.current) setLoading(false)
      }
    },
    [projectId, appliedKeyword, stateFilter, offset],
  )

  useEffect(() => {
    void loadSlides()
    return () => { latestRequest.current++ }
  }, [loadSlides])

  const hasPending = useMemo(
    () => (data?.items ?? []).some((slide) => slide.state === 'validating'),
    [data],
  )

  // 存在导入中的切片时轮询列表
  useEffect(() => {
    if (!hasPending) return
    const timer = window.setInterval(() => {
      void loadSlides(true)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [hasPending, loadSlides])

  const currentProject = projects.find((project) => project.id === projectId)
  const canArchive = currentProject?.role === 'admin'
  const canUpload = canArchive || currentProject?.role === 'researcher'

  const hasFilters = Boolean(appliedKeyword || stateFilter)
  const clearFilters = () => {
    setKeyword('')
    setAppliedKeyword('')
    setStateFilter('')
    setOffset(0)
  }

  const applySearch = () => {
    setOffset(0)
    setAppliedKeyword(keyword.trim())
  }

  const openViewer = (slide: SlideItem) => {
    const query=new URLSearchParams({project:projectId,slide:slide.id})
    for(const key of ['model','model_version_id','model_environment']){const value=search.get(key);if(value)query.set(key,value)}
    navigate('/console/viewer?'+query.toString())
  }

  const confirmArchive = async () => {
    if (!archiveTarget) return
    setArchiving(true)
    try {
      await api.post(`/projects/${projectId}/slides/${archiveTarget.id}/archive`)
      pushToast(`切片「${slideLabel(archiveTarget.name, archiveTarget.tags)}」已归档`, 'success')
      setArchiveTarget(null)
      void loadSlides(true)
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setArchiving(false)
    }
  }

  const total = data?.total ?? 0
  const page = Math.floor(offset / LIMIT) + 1
  const pageCount = Math.max(1, Math.ceil(total / LIMIT))

  return (
    <div className="space-y-5">
      <ConsolePageHeader title={t("切片与分析")}>
        <Button
          size="sm"
          variant="secondary"
          icon={<RefreshCw className="h-4 w-4" />}
          onClick={() => void loadSlides()}
        >
          {t("刷新")}</Button>
        {canUpload && <Button
          size="sm"
          icon={<Upload className="h-4 w-4" />}
          onClick={() => setUploadOpen(true)}
        >
          {t("上传切片")}</Button>}
      </ConsolePageHeader>
      {canUpload && search.get('model_version_id') && (
        <p className="text-sm text-ink-500">{t('已携带上架模型版本。选择或上传自己的图片，再打开阅片器开始识别。')}</p>
      )}

      {t(projectsError ? <ErrorNotice error={projectsError} /> : null)}

      <Card className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1.6fr_1fr]">
          <Field label={t("项目")}>
            <Select
              value={projectId}
              onChange={(event) => {
                selection.current = event.target.value
                setProjectId(event.target.value)
                clearFilters()
              }}
            >
              {t(projects.length === 0 ? <option value="">{t("暂无项目")}</option> : null)}
              {t(projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {t(project.name)}（{t(ROLE_LABEL[project.role] ?? project.role)} ·{t(' ')}
                  {t(project.slide_count)} {t("张）")}</option>
              )))}
            </Select>
          </Field>
          <form
            role="search"
            className="min-w-0"
            onSubmit={(event) => {
              event.preventDefault()
              applySearch()
            }}
          >
            <label className="lamina-label" htmlFor="slide-search">{t('切片名称')}</label>
            <div className="flex">
              <Input
                id="slide-search"
                type="search"
                className="h-10 min-w-0 flex-1 rounded-r-none border-r-0 focus:z-10"
                value={keyword}
                placeholder={t("按切片名称搜索")}
                onChange={(event) => {
                  const value = event.target.value
                  setKeyword(value)
                  if (!value.trim() && appliedKeyword) {
                    setAppliedKeyword('')
                    setOffset(0)
                  }
                }}
              />
              <Button
                type="submit"
                className="shrink-0 whitespace-nowrap rounded-l-none focus-visible:z-10"
                icon={<Search aria-hidden="true" className="h-4 w-4" />}
              >
                {t('搜索')}
              </Button>
            </div>
          </form>
          <Field label={t("状态")}>
            <Select
              value={stateFilter}
              onChange={(event) => {
                setStateFilter(event.target.value)
                setOffset(0)
              }}
            >
              {t(STATE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.label)}
                </option>
              )))}
            </Select>
          </Field>
        </div>

        {t(loading ? (
          <Spinner label={t("正在加载切片…")} />
        ) : error ? (
          <ErrorNotice error={error} onRetry={() => void loadSlides()} />
        ) : !projectId ? (
          <EmptyState title={t("暂无项目")} description={t("当前账号暂无可访问的项目。")} />
        ) : !data?.items.length && hasFilters ? (
          <EmptyState
            title={t("没有符合条件的切片")}
            description={[appliedKeyword && `“${appliedKeyword}”`,
              stateFilter && t(STATE_OPTIONS.find(option => option.value === stateFilter)?.label ?? stateFilter)]
              .filter(Boolean).join(' · ')}
            action={<Button size="sm" variant="secondary" onClick={clearFilters}>{t("清除筛选")}</Button>}
          />
        ) : !data?.items.length && currentProject?.slide_count ? (
          <EmptyState
            title={t("当前项目暂无未归档切片")}
            action={<Button size="sm" variant="secondary" onClick={() => setStateFilter('archived')}>{t("查看已归档切片")}</Button>}
          />
        ) : !data?.items.length ? (
          <EmptyState
            title={t("当前项目暂无切片")}
            description={t(canUpload ? "可以上传切片，或切换到其他项目。" : "请切换到其他项目。")}
            action={
              canUpload ? (
                <Button size="sm" onClick={() => setUploadOpen(true)}>
                  {t("上传切片")}</Button>
              ) : null
            }
          />
        ) : (
          <SlideTable
            projectId={projectId}
            slides={data.items}
            canArchive={canArchive}
            canAnalyze={canUpload}
            onOpen={openViewer}
            onArchive={(slide) => setArchiveTarget(slide)}
          />
        ))}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-sand-200 pt-3 text-xs text-ink-400">
          <span className="tabular-nums">
            {t("共")}{t(total)} {t("张 · 第")}{t(page)}/{t(pageCount)} {t("页")}</span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={offset === 0 || loading}
              icon={<ChevronLeft className="h-3.5 w-3.5" />}
              onClick={() => setOffset(Math.max(0, offset - LIMIT))}
            >
              {t("上一页")}</Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={offset + LIMIT >= total || loading}
              icon={<ChevronRight className="h-3.5 w-3.5" />}
              onClick={() => setOffset(offset + LIMIT)}
            >
              {t("下一页")}</Button>
          </div>
        </div>
      </Card>

      <Modal open={canUpload && uploadOpen} title={t("上传切片")} onClose={() => setUploadOpen(false)}>
        {t(projectId ? (
          <SlideUploader
            projectId={projectId}
            onUploaded={() => {
              setProjects(items => items.map(p => p.id === projectId
                ? { ...p, slide_count: p.slide_count + 1 } : p))
              clearFilters()
              if (!hasFilters && offset === 0) void loadSlides(true)
            }}
          />
        ) : (
          <p className="text-sm text-ink-400">{t("请先选择项目。")}</p>
        ))}
      </Modal>

      <Modal
        open={canArchive && Boolean(archiveTarget)}
        title={t("确认归档切片")}
        onClose={() => setArchiveTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setArchiveTarget(null)}>
              {t("取消")}</Button>
            <Button variant="danger" loading={archiving} onClick={confirmArchive}>
              {t("确认归档")}</Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-500">
          {t("归档后切片「")}{t(archiveTarget && slideLabel(archiveTarget.name, archiveTarget.tags))}{t("」将不再出现在默认列表中，且无法恢复为就绪状态。")}</p>
      </Modal>
    </div>
  )
}
