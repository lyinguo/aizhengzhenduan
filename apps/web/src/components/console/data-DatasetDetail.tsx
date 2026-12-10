/** 数据集详情：样本列表（筛选/分页/删除）、上传样本、生成样例、重新划分、导出清单、类别分布。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Image as ImageIcon,
  Sparkles,
  Split,
  Trash2,
  Upload,
} from 'lucide-react'
import { api, apiUrl, withToken } from '../../lib/api'
import {
  Badge,
  Button,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
  Tabs,
  pushToast,
} from '../ui'
import { errorText, formatPercent } from './data-format'
import {
  SPLITS,
  SPLIT_LABEL,
  type DatasetDetail as DatasetDetailData,
  type DatasetExport,
  type DatasetItemRow,
  type Paged,
  type SplitName,
} from './data-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const ITEM_LIMIT = 12

function ItemThumb({ datasetId, item }: { datasetId: string; item: DatasetItemRow }) {
  useI18n()
  const [broken, setBroken] = useState(false)
  if (broken) {
    return (
      <div className="flex aspect-square w-full items-center justify-center bg-sand-200 text-ink-300">
        <ImageIcon className="h-5 w-5" />
      </div>
    )
  }
  return (
    <img
      src={withToken(apiUrl(`/datasets/${datasetId}/items/${item.id}/image`))}
      alt={t(item.label)}
      loading="lazy"
      onError={() => setBroken(true)}
      className="aspect-square w-full bg-sand-200 object-cover"
    />
  )
}

export default function DatasetDetail({
  datasetId,
  open,
  onClose,
  onChanged,
}: {
  datasetId: string | null
  open: boolean
  onClose: () => void
  onChanged: () => void
}) {
  useI18n()
  const [tab, setTab] = useState<'items' | 'overview'>('items')
  const [detail, setDetail] = useState<DatasetDetailData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const [items, setItems] = useState<Paged<DatasetItemRow> | null>(null)
  const [itemsLoading, setItemsLoading] = useState(false)
  const [itemsError, setItemsError] = useState<unknown>(null)
  const [labelFilter, setLabelFilter] = useState('')
  const [splitFilter, setSplitFilter] = useState('')
  const [offset, setOffset] = useState(0)
  const [pendingDelete, setPendingDelete] = useState<DatasetItemRow | null>(null)
  const [deleting, setDeleting] = useState(false)

  const [uploadLabel, setUploadLabel] = useState('')
  const [uploadSplit, setUploadSplit] = useState<SplitName>('train')
  const [uploadFiles, setUploadFiles] = useState<File[]>([])
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const [perClass, setPerClass] = useState(24)
  const [patchSize, setPatchSize] = useState(256)
  const [generating, setGenerating] = useState(false)

  const [ratios, setRatios] = useState({ train: 0.7, val: 0.2, test: 0.1 })
  const [splitting, setSplitting] = useState(false)
  const [exporting, setExporting] = useState(false)

  const loadDetail = useCallback(async () => {
    if (!datasetId) return
    setLoading(true)
    setError(null)
    try {
      setDetail(await api.get<DatasetDetailData>(`/datasets/${datasetId}`))
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [datasetId])

  const loadItems = useCallback(
    async (silent = false) => {
      if (!datasetId) return
      if (!silent) {
        setItemsLoading(true)
        setItemsError(null)
      }
      try {
        const res = await api.get<Paged<DatasetItemRow>>(`/datasets/${datasetId}/items`, {
          split: splitFilter || undefined,
          label: labelFilter || undefined,
          limit: ITEM_LIMIT,
          offset,
        })
        setItems(res)
      } catch (err) {
        if (!silent) setItemsError(err)
      } finally {
        if (!silent) setItemsLoading(false)
      }
    },
    [datasetId, labelFilter, splitFilter, offset],
  )

  useEffect(() => {
    if (!open || !datasetId) return
    setOffset(0)
    setLabelFilter('')
    setSplitFilter('')
    setTab('items')
  }, [open, datasetId])

  useEffect(() => {
    if (!open || !datasetId) return
    void loadDetail()
  }, [open, datasetId, loadDetail])

  useEffect(() => {
    if (!open || !datasetId) return
    void loadItems()
  }, [open, datasetId, loadItems])

  const refresh = async () => {
    await Promise.all([loadDetail(), loadItems(true)])
    onChanged()
  }

  const submitUpload = async () => {
    if (!datasetId) return
    if (!uploadLabel.trim()) {
      pushToast('请填写类别名称', 'error')
      return
    }
    if (!uploadFiles.length) {
      pushToast('请选择至少一张图片', 'error')
      return
    }
    const form = new FormData()
    form.append('label', uploadLabel.trim())
    form.append('split', uploadSplit)
    uploadFiles.forEach((file) => form.append('files', file))
    setUploading(true)
    try {
      const res = await api.post<{ created: number }>(`/datasets/${datasetId}/items`, form)
      pushToast(`已上传 ${res.created} 个样本`, 'success')
      setUploadFiles([])
      if (fileInputRef.current) fileInputRef.current.value = ''
      await refresh()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setUploading(false)
    }
  }

  const confirmDeleteItem = async () => {
    if (!datasetId || !pendingDelete) return
    setDeleting(true)
    try {
      await api.del(`/datasets/${datasetId}/items/${pendingDelete.id}`)
      pushToast('样本已删除', 'success')
      setPendingDelete(null)
      await refresh()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setDeleting(false)
    }
  }

  const generateSample = async () => {
    if (!datasetId) return
    setGenerating(true)
    try {
      const res = await api.post<{ created: number }>(`/datasets/${datasetId}/generate-sample`, {
        per_class: perClass,
        patch_size: patchSize,
      })
      pushToast(`已生成 ${res.created} 个样例样本`, 'success')
      await refresh()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setGenerating(false)
    }
  }

  const resplit = async () => {
    if (!datasetId) return
    const sum = ratios.train + ratios.val + ratios.test
    if (Math.abs(sum - 1) > 1e-6) {
      pushToast(`train/val/test 比例之和必须为 1（当前 ${sum.toFixed(3)}）`, 'error')
      return
    }
    setSplitting(true)
    try {
      await api.post(`/datasets/${datasetId}/split`, ratios)
      pushToast('已重新划分数据集', 'success')
      await refresh()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setSplitting(false)
    }
  }

  const exportManifest = async () => {
    if (!datasetId) return
    setExporting(true)
    try {
      const data = await api.get<DatasetExport>(`/datasets/${datasetId}/export`)
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `dataset-${detail?.name || datasetId}.json`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      pushToast('清单已导出为 JSON', 'success')
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setExporting(false)
    }
  }

  const counts = detail?.label_counts ?? []
  const total = detail?.item_count ?? 0
  const itemTotal = items?.total ?? 0
  const page = Math.floor(offset / ITEM_LIMIT) + 1
  const pageCount = Math.max(1, Math.ceil(itemTotal / ITEM_LIMIT))

  return (
    <Modal
      open={open}
      size="xl"
      title={t(detail ? `数据集 · ${detail.name}` : '数据集详情')}
      onClose={onClose}
    >
      {t(loading && !detail ? (
        <Spinner label={t("正在加载数据集…")} />
      ) : error ? (
        <ErrorNotice error={error} onRetry={() => void loadDetail()} />
      ) : !detail ? (
        <EmptyState title={t("未找到数据集")} />
      ) : (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-sand-300/70 bg-white/80 px-4 py-3">
              <p className="text-xs text-ink-400">{t("样本总数")}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{t(total)}</p>
            </div>
            <div className="rounded-xl border border-sand-300/70 bg-white/80 px-4 py-3">
              <p className="text-xs text-ink-400">{t("类别数")}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">
                {t(counts.length)}
              </p>
            </div>
            <div className="rounded-xl border border-sand-300/70 bg-white/80 px-4 py-3">
              <p className="text-xs text-ink-400">{t("划分")}</p>
              <p className="mt-1 font-mono text-xs tabular-nums text-ink-500">
                {t(SPLITS.map((name) => `${SPLIT_LABEL[name]} ${detail.split?.[name] ?? 0}`).join(' · '))}
              </p>
            </div>
            <div className="rounded-xl border border-sand-300/70 bg-white/80 px-4 py-3">
              <p className="text-xs text-ink-400">{t("来源")}</p>
              <p className="mt-1 text-sm text-ink-500">{t(detail.source || '手动上传')}</p>
            </div>
          </div>

          <Tabs
            items={[
              { key: 'items', label: '样本', badge: total },
              { key: 'overview', label: '类别分布与工具' },
            ]}
            value={tab}
            onChange={(key) => setTab(key as 'items' | 'overview')}
          />

          {t(tab === 'items' ? (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t("按类别筛选")}>
                  <Select
                    value={labelFilter}
                    onChange={(event) => {
                      setLabelFilter(event.target.value)
                      setOffset(0)
                    }}
                  >
                    <option value="">{t("全部类别")}</option>
                    {t(counts.map((entry) => (
                      <option key={entry.label} value={entry.label}>
                        {t(entry.label)}（{t(entry.count)}）
                      </option>
                    )))}
                  </Select>
                </Field>
                <Field label={t("按划分筛选")}>
                  <Select
                    value={splitFilter}
                    onChange={(event) => {
                      setSplitFilter(event.target.value)
                      setOffset(0)
                    }}
                  >
                    <option value="">{t("全部分划")}</option>
                    {t(SPLITS.map((name) => (
                      <option key={name} value={name}>
                        {t(SPLIT_LABEL[name])}
                      </option>
                    )))}
                  </Select>
                </Field>
                <div className="flex items-end">
                  <Button
                    variant="secondary"
                    size="md"
                    className="w-full"
                    onClick={() => {
                      setLabelFilter('')
                      setSplitFilter('')
                      setOffset(0)
                    }}
                  >
                    {t("重置筛选")}</Button>
                </div>
              </div>

              {t(itemsLoading ? (
                <Spinner label={t("正在加载样本…")} />
              ) : itemsError ? (
                <ErrorNotice error={itemsError} onRetry={() => void loadItems()} />
              ) : !items || items.items.length === 0 ? (
                <EmptyState
                  title={t("暂无样本")}
                  description={t("可以在下方上传图片，或在「类别分布与工具」中生成样例数据。")}
                />
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {t(items.items.map((item) => (
                    <div
                      key={item.id}
                      className="overflow-hidden rounded-xl border border-sand-300/70 bg-white"
                    >
                      <ItemThumb datasetId={detail.id} item={item} />
                      <div className="space-y-2 p-3">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge tone="pine">{t(item.label)}</Badge>
                          <Badge tone="neutral">
                            {t(SPLIT_LABEL[item.split] ?? item.split)}
                          </Badge>
                        </div>
                        <p className="font-mono text-[11px] tabular-nums text-ink-400">
                          {t(item.patch_x === null || item.patch_x === undefined
                            ? '上传图片'
                            : `x=${item.patch_x} y=${item.patch_y} · ${item.patch_size}px`)}
                        </p>
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-coral-600 hover:text-coral-600"
                            icon={<Trash2 className="h-3.5 w-3.5" />}
                            onClick={() => setPendingDelete(item)}
                          >
                            {t("删除")}</Button>
                        </div>
                      </div>
                    </div>
                  )))}
                </div>
              ))}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-sand-200 pt-3 text-xs text-ink-400">
                <span className="tabular-nums">
                  {t("共")}{t(itemTotal)} {t("个样本 · 第")}{t(page)}/{t(pageCount)} {t("页")}</span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={offset === 0 || itemsLoading}
                    icon={<ChevronLeft className="h-3.5 w-3.5" />}
                    onClick={() => setOffset(Math.max(0, offset - ITEM_LIMIT))}
                  >
                    {t("上一页")}</Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={offset + ITEM_LIMIT >= itemTotal || itemsLoading}
                    icon={<ChevronRight className="h-3.5 w-3.5" />}
                    onClick={() => setOffset(offset + ITEM_LIMIT)}
                  >
                    {t("下一页")}</Button>
                </div>
              </div>

              <div className="space-y-3 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                <p className="text-sm font-medium text-ink">{t("上传样本")}</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label={t("类别")} required>
                    <Input
                      value={uploadLabel}
                      placeholder={t("例如 tumor")}
                      onChange={(event) => setUploadLabel(event.target.value)}
                    />
                  </Field>
                  <Field label={t("划分")}>
                    <Select
                      value={uploadSplit}
                      onChange={(event) => setUploadSplit(event.target.value as SplitName)}
                    >
                      {t(SPLITS.map((name) => (
                        <option key={name} value={name}>
                          {t(SPLIT_LABEL[name])}
                        </option>
                      )))}
                    </Select>
                  </Field>
                  <Field label={t("图片（可多选）")} hint="支持 png/jpg/webp/bmp/tif">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept="image/*"
                      className="block w-full text-xs text-ink-500 file:mr-3 file:rounded-lg file:border-0 file:bg-sand-200 file:px-3 file:py-2 file:text-xs file:font-medium file:text-ink"
                      onChange={(event) => setUploadFiles(Array.from(event.target.files ?? []))}
                    />
                  </Field>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-ink-400">
                    {t("已选择")}{t(uploadFiles.length)} {t("个文件")}</span>
                  <Button
                    size="sm"
                    icon={<Upload className="h-4 w-4" />}
                    loading={uploading}
                    onClick={submitUpload}
                  >
                    {t("上传样本")}</Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="space-y-3 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                <p className="text-sm font-medium text-ink">{t("类别分布")}</p>
                {t(counts.length === 0 ? (
                  <p className="text-xs text-ink-400">{t("暂无类别数据。")}</p>
                ) : (
                  <div className="space-y-3">
                    {t(counts.map((entry) => (
                      <div key={entry.label} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-ink">{t(entry.label)}</span>
                          <span className="font-mono tabular-nums text-ink-400">
                            {t(entry.count)} · {t(formatPercent(total ? entry.count / total : 0))}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                          <div
                            className="h-full rounded-full bg-pine-600"
                            style={{
                              width: `${total ? Math.max(2, (entry.count / total) * 100) : 0}%`,
                            }}
                          />
                        </div>
                      </div>
                    )))}
                  </div>
                ))}
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-3 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                  <p className="text-sm font-medium text-ink">{t("生成样例数据")}</p>
                  <p className="text-xs leading-relaxed text-ink-400">
                    {t("会生成一张合成切片并按类别采样图块，耗时数秒到数十秒。")}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("每类样本数")} hint="1–500">
                      <Input
                        type="number"
                        min={1}
                        max={500}
                        value={perClass}
                        onChange={(event) => setPerClass(Number(event.target.value) || 1)}
                      />
                    </Field>
                    <Field label={t("图块尺寸")} hint="32–2048 px">
                      <Input
                        type="number"
                        min={32}
                        max={2048}
                        value={patchSize}
                        onChange={(event) => setPatchSize(Number(event.target.value) || 256)}
                      />
                    </Field>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      icon={<Sparkles className="h-4 w-4" />}
                      loading={generating}
                      onClick={generateSample}
                    >
                      {t(generating ? '生成中…' : '生成样例数据')}
                    </Button>
                  </div>
                </div>

                <div className="space-y-3 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                  <p className="text-sm font-medium text-ink">{t("重新划分")}</p>
                  <p className="text-xs leading-relaxed text-ink-400">
                    {t("按样本顺序重新分配 train/val/test，比例之和必须为 1。")}</p>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {t(SPLITS.map((name) => (
                      <Field key={name} label={t(SPLIT_LABEL[name])}>
                        <Input
                          type="number"
                          min={0}
                          max={1}
                          step={0.05}
                          value={ratios[name]}
                          onChange={(event) =>
                            setRatios((prev) => ({
                              ...prev,
                              [name]: Number(event.target.value) || 0,
                            }))
                          }
                        />
                      </Field>
                    )))}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs tabular-nums text-ink-400">
                      {t("合计")}{t((ratios.train + ratios.val + ratios.test).toFixed(2))}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Split className="h-4 w-4" />}
                      loading={splitting}
                      onClick={resplit}
                    >
                      {t("应用划分")}</Button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                <div>
                  <p className="text-sm font-medium text-ink">{t("导出清单")}</p>
                  <p className="text-xs text-ink-400">
                    {t("导出数据集元信息与全部样本的标签、划分、相对路径与图块坐标。")}</p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Download className="h-4 w-4" />}
                  loading={exporting}
                  onClick={exportManifest}
                >
                  {t("下载 JSON")}</Button>
              </div>
            </div>
          ))}
        </div>
      ))}

      <Modal
        open={Boolean(pendingDelete)}
        title={t("确认删除样本")}
        onClose={() => setPendingDelete(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPendingDelete(null)}>
              {t("取消")}</Button>
            <Button variant="danger" loading={deleting} onClick={confirmDeleteItem}>
              {t("确认删除")}</Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-500">
          {t("将删除类别为「")}{t(pendingDelete?.label)}{t("」的样本记录，删除后无法恢复。")}</p>
      </Modal>
    </Modal>
  )
}
