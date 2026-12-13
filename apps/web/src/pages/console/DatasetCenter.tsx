import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle, Modal } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
import { parseDatasetLabels } from '../../lib/datasetInput'
import DatasetWorkspace, { datasetState } from './DatasetWorkspace'

const input = 'w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
export default function DatasetCenter() {
  useI18n()
  const { datasetId } = useParams()
  return datasetId ? <DatasetWorkspace key={datasetId} datasetId={datasetId} /> : <DatasetList />
}

function DatasetList() {
  const navigate = useNavigate()
  const [items, setItems] = useState<any[]>([]),
    [categories, setCategories] = useState<any[]>([])
  const [params, setParams] = useSearchParams()
  const creating = params.get('new') === '1'
  const requestedKind = creating ? params.get('kind') : null
  const setCreating = (open: boolean) => setParams(open ? { new: '1' } : {}, { replace: true })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false)
  const [name, setName] = useState(''),
    [kind, setKind] = useState('tissue_semantic'),
    [source, setSource] = useState(''),
    [license, setLicense] = useState(''),
    [labels, setLabels] = useState('')
  const [description, setDescription] = useState(''),
    [draft, setDraft] = useState('v1')
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('')
  const [trash, setTrash] = useState(false),
    [dataType, setDataType] = useState('patch')
  useEffect(() => {
    let active = true
    Promise.all([api.get<any>('/lifecycle/datasets', { compact: true }), api.get<any>('/lifecycle/categories')])
      .then(([list, kinds]) => {
        if (!active) return
        setItems(list.items)
        setCategories(kinds.items)
        const requested = kinds.items.find((c: any) => c.kind === requestedKind)
        if (requested) {
          setKind(requested.kind)
          setLabels((requested.classes || []).join('\n'))
        }
      })
      .catch((e) => {
        if (active) setError(e)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [requestedKind])
  const target = categories.find((c) => c.kind === kind)
  const needsLabels = target && ['classification', 'segmentation', 'instance'].includes(target.task)
  const chooseKind = (value: string) => {
    setKind(value)
    const classes = categories.find((c) => c.kind === value)?.classes || []
    setLabels(classes.join('\n'))
  }
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const visible = items.filter(
    (x) =>
      (trash ? x.state === 'deleted' : x.state !== 'deleted') &&
      (!filter || x.kind === filter) &&
      x.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title={t('数据集管理')} />
        <Button
          disabled={!categories.length}
          onClick={() => {
            setError(null)
            setCreating(true)
          }}
        >
          {t('新建数据集')}
        </Button>
      </div>
      {!creating && error ? <ErrorNotice error={error} /> : null}
      <Modal
        open={creating}
        title={t('新建数据集')}
        size="lg"
        onClose={() => {
          if (!busy) {
            setCreating(false)
            setError(null)
          }
        }}
      >
        <div className="space-y-3 text-sm">
          <div className="grid gap-3 md:grid-cols-2">
            <label>
              {t('数据集名称')}
              <input
                aria-label={t('数据集名称')}
                className={input}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              {t('功能类别')}
              <select
                aria-label={t('功能类别')}
                className={input}
                value={kind}
                onChange={(e) => chooseKind(e.target.value)}
              >
                {categories.map((c) => (
                  <option value={c.kind} key={c.kind}>
                    {t(c.name)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('数据来源及授权链接')}
              <input
                aria-label={t('数据来源及授权链接')}
                className={input}
                value={source}
                onChange={(e) => setSource(e.target.value)}
              />
            </label>
            <label>
              {t('数据许可证')}
              <input
                aria-label={t('数据许可证')}
                className={input}
                value={license}
                onChange={(e) => setLicense(e.target.value)}
              />
            </label>
            <label>
              {t('数据集版本')}
              <input
                aria-label={t('数据集版本')}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={64}
                className={input}
              />
            </label>
            <label>
              {t('数据类型')}
              <select
                className={input}
                aria-label={t('数据类型')}
                value={dataType}
                onChange={(e) => setDataType(e.target.value)}
              >
                {['patch', 'wsi', 'image', 'annotation'].map((x) => (
                  <option key={x} value={x}>
                    {t(
                      (
                        { patch: '图块', wsi: '全切片', image: '图片', annotation: '带标注图片' } as Record<
                          string,
                          string
                        >
                      )[x],
                    )}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            {t('数据集说明')}
            <textarea
              aria-label={t('数据集说明')}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className={input}
            />
          </label>
          {needsLabels && (
            <>
              <label className="block">
                {t('类别标签（每行一个）')}
                <textarea
                  aria-label={t('类别标签（每行一个）')}
                  className={input}
                  value={labels}
                  onChange={(e) => setLabels(e.target.value)}
                />
              </label>
              <p className="text-xs">
                {t('自定义分类标签可使用组织分类类别；九类结直肠模型要求其固定九类标签。')}
              </p>
              {target?.classes?.length ? (
                <Button variant="secondary" onClick={() => setLabels(target.classes.join('\n'))}>
                  {t('填入预置模型标签')}
                </Button>
              ) : null}
            </>
          )}
          <p className="text-xs text-ink-500">
            {t('请填写名称、来源、授权与版本。创建后可下载本任务的上传模板。')}
          </p>
          {error ? <ErrorNotice error={error} /> : null}
          <Button
            disabled={
              busy ||
              !name.trim() ||
              !license.trim() ||
              !source.trim() ||
              !draft.trim() ||
              !target ||
              (needsLabels && !labels.trim())
            }
            onClick={() =>
              void run(async () => {
                const row = await api.post<any>('/lifecycle/datasets', {
                  name,
                  kind,
                  description,
                  version: draft.trim(),
                  data_type: dataType,
                  source_info: { source: source.trim(), license: license.trim(), synthetic: false },
                  label_schema: parseDatasetLabels(labels),
                })
                navigate('/console/data-center/' + row.id)
              })
            }
          >
            {t('创建数据集')}
          </Button>
        </div>
      </Modal>
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
            <input
              aria-label={t('搜索数据集')}
              className={input}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('搜索数据集')}
            />
            <select
              className={input}
              aria-label={t('筛选功能类别')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">{t('全部类别')}</option>
              {categories.map((c) => (
                <option key={c.kind} value={c.kind}>
                  {t(c.name)}
                </option>
              ))}
            </select>
          </div>
          <label className="text-sm">
            <input type="checkbox" checked={trash} onChange={(e) => setTrash(e.target.checked)} />
            {t('查看回收站')}
          </label>
        </div>
        {loading ? (
          <p>{t('加载中…')}</p>
        ) : !visible.length ? (
          <p className="py-8 text-center text-sm text-ink-500">{t('暂无匹配的数据集')}</p>
        ) : null}
        <div className="divide-y divide-sand-200">
          {visible.map((row) => (
            <Link
              key={row.id}
              to={'/console/data-center/' + row.id}
              className="grid items-center gap-2 rounded-lg px-2 py-4 text-sm hover:bg-sand-100 md:grid-cols-[minmax(0,1fr)_7rem_6rem_6rem]"
            >
              <div>
                <strong className="break-all text-pine-700">{row.name}</strong>
                <p className="mt-1 text-xs text-ink-500">
                  {t(categories.find((c) => c.kind === row.kind)?.name || row.kind)}
                </p>
              </div>
              <span>
                {row.item_count} {t('个样本')}
              </span>
              <span>
                {row.version_count} {t('个版本')}
              </span>
              <span className="text-pine-700">{t(datasetState(row))} ›</span>
            </Link>
          ))}
        </div>
      </Card>
    </div>
  )
}
