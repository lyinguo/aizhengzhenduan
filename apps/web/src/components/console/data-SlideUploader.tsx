/**
 * 切片分片续传上传：创建会话 → 循环提交分片（带 X-Chunk-SHA256）→ 完成 → 轮询导入状态。
 * 暂停即停止后续请求，继续时以服务端 next_offset 为准恢复。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileImage, Pause, Play, Upload } from 'lucide-react'
import { ApiError, api, apiUrl, tokenStore } from '../../lib/api'
import { Button, ErrorNotice, Spinner, pushToast } from '../ui'
import { formatBytes } from './data-format'
import type { SlideItem, UploadSession } from './data-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


type Phase = 'idle' | 'uploading' | 'processing' | 'done' | 'error'

interface Session {
  uploadId: string
  chunkBytes: number
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return null
  const digest = await subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** 二进制分片必须绕过 apiFetch 的 JSON 序列化，直接用 fetch 发送。 */
async function putChunk(
  path: string,
  buffer: ArrayBuffer,
  sha256: string | null,
): Promise<{ next_offset: number; replayed?: boolean }> {
  const token = tokenStore.get()
  const response = await fetch(apiUrl(path), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(sha256 ? { 'X-Chunk-SHA256': sha256 } : {}),
    },
    body: buffer,
  })
  if (!response.ok) {
    let payload = { code: 'HTTP_ERROR', message: response.statusText }
    try {
      const data = await response.json()
      if (data?.error) payload = data.error
    } catch {
      /* 忽略非 JSON 响应 */
    }
    throw new ApiError(response.status, payload)
  }
  return (await response.json()) as { next_offset: number; replayed?: boolean }
}

export default function SlideUploader({
  projectId,
  onUploaded,
}: {
  projectId: string
  onUploaded: (slideId: string) => void
}) {
  useI18n()
  const [file, setFile] = useState<File | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [paused, setPaused] = useState(false)
  const [uploaded, setUploaded] = useState(0)
  const [total, setTotal] = useState(0)
  const [chunkBytes, setChunkBytes] = useState(0)
  const [slideState, setSlideState] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [starting, setStarting] = useState(false)

  const inputRef = useRef<HTMLInputElement | null>(null)
  const sessionRef = useRef<Session | null>(null)
  const pausedRef = useRef(false)
  const pumpingRef = useRef(false)
  const aliveRef = useRef(true)
  const onUploadedRef = useRef(onUploaded)

  useEffect(() => {
    onUploadedRef.current = onUploaded
  }, [onUploaded])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  // 切换项目时重置会话
  useEffect(() => {
    sessionRef.current = null
    pausedRef.current = false
    pumpingRef.current = false
    setFile(null)
    setPhase('idle')
    setPaused(false)
    setUploaded(0)
    setTotal(0)
    setFailure(null)
    setError(null)
    setSlideState('')
  }, [projectId])

  const waitForSlide = useCallback(
    async (slideId: string) => {
      for (let attempt = 0; attempt < 600; attempt += 1) {
        if (!aliveRef.current) return
        const slide = await api.get<SlideItem>(`/projects/${projectId}/slides/${slideId}`)
        if (!aliveRef.current) return
        setSlideState(slide.state)
        if (slide.state === 'ready') {
          setPhase('done')
          pushToast(`切片「${slide.name}」已就绪`, 'success')
          onUploadedRef.current(slideId)
          return
        }
        if (slide.state === 'failed') {
          setFailure(slide.error_message || '切片导入失败')
          setPhase('error')
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    },
    [projectId],
  )

  const pump = useCallback(
    async (target: File, session: Session) => {
      if (pumpingRef.current) return
      pumpingRef.current = true
      try {
        // 每次进入循环都以服务端进度为准，支持暂停/中断后恢复
        const info = await api.get<UploadSession>(
          `/projects/${projectId}/uploads/${session.uploadId}`,
        )
        let offset = info.next_offset
        if (aliveRef.current) setUploaded(offset)
        let conflicts = 0
        while (offset < target.size) {
          if (pausedRef.current || !aliveRef.current) return
          const end = Math.min(offset + session.chunkBytes, target.size)
          const buffer = await target.slice(offset, end).arrayBuffer()
          const sha = await sha256Hex(buffer)
          try {
            const result = await putChunk(
              `/projects/${projectId}/uploads/${session.uploadId}/parts/${offset}`,
              buffer,
              sha,
            )
            offset = typeof result.next_offset === 'number' ? result.next_offset : end
          } catch (err) {
            if (err instanceof ApiError && err.code === 'OFFSET_CONFLICT' && conflicts < 3) {
              conflicts += 1
              const resync = await api.get<UploadSession>(
                `/projects/${projectId}/uploads/${session.uploadId}`,
              )
              offset = resync.next_offset
            } else {
              throw err
            }
          }
          if (aliveRef.current) setUploaded(offset)
        }
        if (pausedRef.current || !aliveRef.current) return
        const done = await api.post<{ slide_id: string; state: string }>(
          `/projects/${projectId}/uploads/${session.uploadId}/complete`,
        )
        if (!aliveRef.current) return
        setPhase('processing')
        await waitForSlide(done.slide_id)
      } catch (err) {
        if (!aliveRef.current) return
        setError(err)
        setPhase('error')
      } finally {
        pumpingRef.current = false
      }
    },
    [projectId, waitForSlide],
  )

  const start = async () => {
    if (!file || starting) return
    setStarting(true)
    setError(null)
    setFailure(null)
    try {
      const session = await api.post<UploadSession>(`/projects/${projectId}/uploads`, {
        name: file.name,
        size_bytes: file.size,
      })
      const next: Session = {
        uploadId: session.upload_id,
        chunkBytes: session.chunk_bytes,
      }
      sessionRef.current = next
      setChunkBytes(session.chunk_bytes)
      setTotal(file.size)
      setUploaded(session.next_offset ?? 0)
      pausedRef.current = false
      setPaused(false)
      setPhase('uploading')
      void pump(file, next)
    } catch (err) {
      setError(err)
      setPhase('error')
    } finally {
      setStarting(false)
    }
  }

  const pause = () => {
    pausedRef.current = true
    setPaused(true)
  }

  const resume = () => {
    if (!file || !sessionRef.current) return
    pausedRef.current = false
    setPaused(false)
    setError(null)
    setPhase('uploading')
    void pump(file, sessionRef.current)
  }

  const reset = () => {
    sessionRef.current = null
    pausedRef.current = false
    setFile(null)
    setPhase('idle')
    setPaused(false)
    setUploaded(0)
    setTotal(0)
    setFailure(null)
    setError(null)
    setSlideState('')
    if (inputRef.current) inputRef.current.value = ''
  }

  const percent = total > 0 ? Math.min(100, Math.round((uploaded / total) * 100)) : 0

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-sand-300 bg-white/60 px-4 py-4">
        <FileImage className="h-5 w-5 text-pine-600" />
        <div className="min-w-0 flex-1">
          {t(file ? (
            <>
              <p className="truncate text-sm font-medium text-ink">{t(file.name)}</p>
              <p className="text-xs tabular-nums text-ink-400">
                {t(formatBytes(file.size))}
                {t(chunkBytes ? ` · 分片 ${formatBytes(chunkBytes)}` : '')}
              </p>
            </>
          ) : (
            <p className="text-sm text-ink-400">
              {t("支持 PNG/JPEG/BMP/WebP 普通图片和 TIFF/SVS 等切片；普通图片最多3200万像素，单文件不超过5 GB。")}</p>
          ))}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.bmp,.webp,.tif,.tiff,.svs,.ndpi,.mrxs,.scn"
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0] ?? null
            sessionRef.current = null
            setFile(picked)
            setPhase('idle')
            setPaused(false)
            setUploaded(0)
            setTotal(picked?.size ?? 0)
            setFailure(null)
            setError(null)
          }}
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={phase === 'uploading' || phase === 'processing'}
          onClick={() => inputRef.current?.click()}
        >
          {t("选择文件")}</Button>
      </div>

      {t(phase === 'idle' && file ? (
        <div className="flex justify-end">
          <Button icon={<Upload className="h-4 w-4" />} loading={starting} onClick={start}>
            {t("开始上传")}</Button>
        </div>
      ) : null)}

      {t(phase === 'uploading' ? (
        <div className="space-y-2 rounded-2xl border border-sand-300/70 bg-white/80 p-4">
          <div className="flex items-center justify-between text-xs text-ink-500">
            <span>{t(paused ? '已暂停，可随时继续' : '正在上传分片…')}</span>
            <span className="font-mono tabular-nums">
              {t(formatBytes(uploaded))} / {t(formatBytes(total))} · {t(percent)}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
            <div
              className="h-full rounded-full bg-pine-600 transition-all"
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="flex justify-end">
            {t(paused ? (
              <Button size="sm" icon={<Play className="h-4 w-4" />} onClick={resume}>
                {t("继续")}</Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                icon={<Pause className="h-4 w-4" />}
                onClick={pause}
              >
                {t("暂停")}</Button>
            ))}
          </div>
        </div>
      ) : null)}

      {t(phase === 'processing' ? (
        <div className="rounded-2xl border border-sand-300/70 bg-white/80">
          <Spinner label={t(`分片已合并，正在导入切片（${slideState || 'validating'}）…`)} />
        </div>
      ) : null)}

      {t(phase === 'done' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-pine-500/40 bg-pine-50 px-4 py-3 text-sm text-pine-700">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            {t("切片已导入完成")}</span>
          <Button size="sm" variant="secondary" onClick={reset}>
            {t("继续上传")}</Button>
        </div>
      ) : null)}

      {t(phase === 'error' && failure ? (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-coral-500/30 bg-coral-100/60 px-4 py-3 text-sm text-coral-600">
          <span className="inline-flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {t("导入失败：")}{t(failure)}
          </span>
          <Button size="sm" variant="accent" onClick={reset}>
            {t("重新选择文件")}</Button>
        </div>
      ) : null)}

      {t(phase === 'error' && !failure && error ? (
        <ErrorNotice
          error={error}
          onRetry={sessionRef.current && file ? resume : file ? start : reset}
        />
      ) : null)}
    </div>
  )
}
