/**
 * 主画布：OpenSeadragon 加载 DZI 瓦片，并在同一世界坐标（level 0 像素）上叠加结果图层。
 * 图层顺序：原图 → 结果叠加层 → 滑动对比的原图裁剪层。
 * 切换模型时先移除旧图层再添加新图层，并用代数标记处理异步回调竞态。
 */
import OpenSeadragon from 'openseadragon'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { pushToast } from '../components/ui'
import { downloadBlob } from '../lib/download'
import AnnotationLayer from './AnnotationLayer'
import CompareDivider from './CompareView'
import Minimap from './Minimap'
import RoiLayer from './RoiLayer'
import ScaleBar from './ScaleBar'
import VectorLayer from './VectorLayer'
import { MAX_NUCLEI } from './nucleiSelection'
import { bindNucleiCanvas, createNucleiPainter, type NucleiPaintOptions } from './nucleiCanvas'
import { createBaseTileSource, createOverlayTileSource } from './tileSources'
import { isNucleiVector, isSimilarVector } from './types'
import { viewportStore } from './viewportStore'
import { formatMagnification } from './format'
import { isRasterOverlay, partialStainBounds, resultClipBounds } from './overlayGeometry'
import type {
  AnnotationItem,
  JobResult,
  IntensityRange,
  RoiRect,
  SimilarMatch,
  VectorPayload,
  ViewerApi,
  ViewerSlide,
  ViewerSource,
  ViewportInfo,
} from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface ViewerCanvasProps {
  source: ViewerSource
  slide: ViewerSlide
  result: JobResult | null
  overlayVisible: boolean
  overlayOpacity: number
  visibleClasses: string[]
  intensityRange: IntensityRange | null
  vector: VectorPayload | null
  annotations: AnnotationItem[]
  compare: boolean
  split: number
  onSplitChange: (value: number) => void
  roiTool: boolean
  roi: RoiRect | null
  onRoiChange: (roi: RoiRect | null) => void
  apiRef: React.MutableRefObject<ViewerApi | null>
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    const timer = window.setTimeout(() => reject(new Error('图片解码超时')), 8000)
    image.onload = () => { window.clearTimeout(timer); resolve(image) }
    image.onerror = () => { window.clearTimeout(timer); reject(new Error('图片解码失败')) }
    image.src = url
  })
}

async function drawSvg(ctx: CanvasRenderingContext2D, svg: SVGSVGElement, width: number, height: number) {
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))
  const xml = new XMLSerializer().serializeToString(clone)
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }))
  try { ctx.drawImage(await loadImage(url), 0, 0, width, height) }
  finally { URL.revokeObjectURL(url) }
}

export default function ViewerCanvas({
  source,
  slide,
  result,
  overlayVisible,
  overlayOpacity,
  visibleClasses,
  intensityRange,
  vector,
  annotations,
  compare,
  split,
  onSplitChange,
  roiTool,
  roi,
  onRoiChange,
  apiRef,
}: ViewerCanvasProps) {
  useI18n()
  const stageRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const vectorSvgRef = useRef<SVGSVGElement>(null)
  const roiSvgRef = useRef<SVGSVGElement>(null)
  const annotationSvgRef = useRef<SVGSVGElement>(null)
  const coverageSvgRef = useRef<SVGSVGElement>(null)

  const viewerRef = useRef<OpenSeadragon.Viewer | null>(null)
  const baseItemRef = useRef<OpenSeadragon.TiledImage | null>(null)

  const [viewer, setViewer] = useState<OpenSeadragon.Viewer | null>(null)
  const [baseItem, setBaseItem] = useState<OpenSeadragon.TiledImage | null>(null)
  const [overlayItem, setOverlayItem] = useState<OpenSeadragon.TiledImage | null>(null)
  const [compareItem, setCompareItem] = useState<OpenSeadragon.TiledImage | null>(null)
  const [info, setInfo] = useState<ViewportInfo | null>(null)
  const [nucleiTruncated, setNucleiTruncated] = useState(false)
  const nucleiPainter = useMemo(() => result?.kind === 'nuclei_segmentation' && isNucleiVector(vector)
    ? createNucleiPainter(vector) : null, [vector, result?.kind])
  const nucleiOptions = useRef<NucleiPaintOptions>({classes: visibleClasses, roi, compare, split})

  const classesKey = visibleClasses.join(',')
  const rangeKey = intensityRange ? `${intensityRange.low}-${intensityRange.high}` : ''
  const overlay = result?.overlay ?? null
  const jobId = result?.job_id ?? null
  // 切片几何变化才重开原图，避免数据重载（对象换引用）时重置当前视野
  const slideKey = `${slide.id}:${slide.width}x${slide.height}:${slide.levels.zmax}:${slide.levels.tile_size}:${slide.levels.overlap}`
  // 叠加层金字塔变化才重建图层
  const overlayKey = overlay
    ? `${overlay.type}:${overlay.width}x${overlay.height}:${overlay.max_level}:${overlay.tile_size}`
    : 'none'

  // ---------------------------------------------------------------- 查看器实例
  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const instance = OpenSeadragon({
      element,
      drawer: 'canvas',
      showNavigationControl: false,
      showNavigator: false,
      animationTime: 0.8,
      blendTime: 0.15,
      constrainDuringPan: true,
      maxZoomPixelRatio: 6,
      minZoomImageRatio: 0.5,
      visibilityRatio: 0.5,
      gestureSettingsMouse: {
        clickToZoom: false,
        dblClickToZoom: true,
        scrollToZoom: true,
      },
      // 导出 PNG 需要保留绘图缓冲
      preserveDrawingBuffer: true,
    } as OpenSeadragon.Options)
    instance.addHandler('open-failed', () => pushToast('切片瓦片加载失败', 'error'))
    viewerRef.current = instance
    setViewer(instance)
    return () => {
      viewerRef.current = null
      baseItemRef.current = null
      setViewer(null)
      setOverlayItem(null)
      setCompareItem(null)
      setInfo(null)
      viewportStore.set(null)
      instance.destroy()
    }
  }, [])

  // ---------------------------------------------------------------- 原图
  useEffect(() => {
    if (!viewer) return
    let cancelled = false
    baseItemRef.current = null
    setBaseItem(null)
    viewer.open({
      tileSource: createBaseTileSource(source, slide),
      width: slide.width,
      success: (event: { item: OpenSeadragon.TiledImage }) => {
        if (cancelled) {
          try {
            viewer.world.removeItem(event.item)
          } catch {
            /* 图层已被清理 */
          }
          return
        }
        baseItemRef.current = event.item
        setBaseItem(event.item)
      },
      error: () => {
        if (!cancelled) pushToast('切片加载失败', 'error')
      },
    } as never)
    return () => {
      cancelled = true
      baseItemRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, source, slideKey])

  // ---------------------------------------------------------------- 结果叠加层
  useEffect(() => {
    // 类别全部关闭时不加载叠加层（后端在缺少 classes 参数时会返回全部类别）
    const hasClasses = overlay?.type === 'heatmap' || isRasterOverlay(overlay) || visibleClasses.length > 0
    if (!viewer || !baseItem || !overlay || !jobId || !overlayVisible || !hasClasses) {
      setOverlayItem(null)
      return
    }
    let cancelled = false
    let added: OpenSeadragon.TiledImage | null = null
    viewer.addTiledImage({
      tileSource: createOverlayTileSource(source, jobId, overlay, visibleClasses, intensityRange),
      width: isRasterOverlay(overlay) || overlay.origin_x !== undefined ? overlay.width * (overlay.downsample || 1) : slide.width,
      x: overlay.origin_x || 0,
      y: overlay.origin_y || 0,
      // 固定在原图之上、滑动对比层之下，避免切换模型时叠加层盖住左侧原图
      index: 1,
      opacity: overlayOpacity,
      success: (event: { item: OpenSeadragon.TiledImage }) => {
        added = event.item
        if (cancelled) {
          try {
            viewer.world.removeItem(event.item)
          } catch {
            /* 图层已被清理 */
          }
          return
        }
        setOverlayItem(event.item)
      },
      error: () => {
        if (!cancelled) pushToast('叠加层加载失败', 'error')
      },
    } as never)
    return () => {
      cancelled = true
      setOverlayItem(null)
      if (added) {
        try {
          viewer.world.removeItem(added)
        } catch {
          /* 图层已被清理 */
        }
      }
    }
    // 透明度由下面的 effect 单独更新，避免拖动滑块时重建图层
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, baseItem, source, slide.width, jobId, overlayKey, overlayVisible, classesKey, rangeKey])

  useLayoutEffect(() => {
    nucleiOptions.current = {classes: visibleClasses, roi, compare, split}
    viewer?.forceRedraw()
  }, [viewer, classesKey, roi, compare, split])

  useLayoutEffect(() => {
    if (!viewer || !baseItem || !nucleiPainter || !overlayVisible) {
      setNucleiTruncated(false)
      return
    }
    const layer = bindNucleiCanvas(viewer, nucleiPainter, () => nucleiOptions.current, setNucleiTruncated)
    return layer.dispose
  }, [viewer, baseItem, nucleiPainter, overlayVisible])

  // Clip in the overlay's own pixel coordinates, after mapping from the base image.
  useEffect(() => {
    if (!overlayItem) return
    const base = baseItemRef.current
    const clip=resultClipBounds(result,slide,roi)
    const empty=Boolean(clip && (clip.width<=0 || clip.height<=0))
    overlayItem.setOpacity(empty ? 0 : overlayOpacity)
    if (!clip || empty || !base) { overlayItem.setClip(null as unknown as OpenSeadragon.Rect); return }
    const rect = base.imageToViewportRectangle(clip.x, clip.y, clip.width, clip.height)
    overlayItem.setClip(overlayItem.viewportToImageRectangle(rect))
  }, [overlayItem, overlayOpacity, roi, result, slide])

  // ---------------------------------------------------------------- 滑动对比（左侧原图）
  // 分割线按舞台（屏幕）宽度百分比定位，而 TiledImage.setClip 接收的是图像像素坐标，
  // 因此裁剪边界必须由分割线的屏幕坐标实时换算，否则缩放/平移后会与分割线错位。
  const splitRef = useRef(split)
  splitRef.current = split

  const computeCompareClip = useCallback(() => {
    const base = baseItemRef.current
    const instance = viewerRef.current
    const element = stageRef.current
    if (!base || !instance || !element) return null
    const width = element.clientWidth
    if (!width) return null
    const screenX = (splitRef.current / 100) * width
    const point = instance.viewport.pointFromPixel(new OpenSeadragon.Point(screenX, 0), true)
    const image = base.viewportToImageCoordinates(point, true)
    if (!Number.isFinite(image.x)) return null
    // 分割线位于图像左边界之外时保留 0.5px，避免退化成零宽矩形
    const clipWidth = Math.min(slide.width, Math.max(0.5, image.x))
    return new OpenSeadragon.Rect(0, 0, clipWidth, slide.height)
  }, [slide.width, slide.height])

  useEffect(() => {
    if (!viewer || !baseItem || !compare) {
      setCompareItem(null)
      return
    }
    let cancelled = false
    let added: OpenSeadragon.TiledImage | null = null
    viewer.addTiledImage({
      tileSource: createBaseTileSource(source, slide),
      width: slide.width,
      x: 0,
      y: 0,
      success: (event: { item: OpenSeadragon.TiledImage }) => {
        added = event.item
        if (cancelled) {
          try {
            viewer.world.removeItem(event.item)
          } catch {
            /* 图层已被清理 */
          }
          return
        }
        const rect = computeCompareClip()
        if (rect) event.item.setClip(rect)
        setCompareItem(event.item)
      },
    } as never)
    return () => {
      cancelled = true
      setCompareItem(null)
      if (added) {
        try {
          viewer.world.removeItem(added)
        } catch {
          /* 图层已被清理 */
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, baseItem, source, slideKey, compare])

  // 分割线移动、视野缩放/平移/尺寸变化时都要重新换算裁剪边界
  useEffect(() => {
    if (!viewer || !compare || !compareItem) return
    const apply = () => {
      const rect = computeCompareClip()
      if (rect) compareItem.setClip(rect)
    }
    apply()
    viewer.addHandler('animation', apply)
    viewer.addHandler('update-viewport', apply)
    viewer.addHandler('resize', apply)
    viewer.addHandler('open', apply)
    return () => {
      viewer.removeHandler('animation', apply)
      viewer.removeHandler('update-viewport', apply)
      viewer.removeHandler('resize', apply)
      viewer.removeHandler('open', apply)
    }
  }, [viewer, compare, compareItem, split, computeCompareClip])

  // ---------------------------------------------------------------- 视口状态
  useEffect(() => {
    if (!viewer) return
    let frame = 0
    const update = () => {
      frame = 0
      const viewport = viewer.viewport
      const bounds = viewport.getBounds(true)
      const size = viewport.getContainerSize()
      if (!bounds.width || !size.x) return
      const next: ViewportInfo = {
        bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
        pxPerLevel0: size.x / bounds.width,
        width: size.x,
        height: size.y,
      }
      setInfo(next)
      viewportStore.set(next)
    }
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    viewer.addHandler('animation', schedule)
    viewer.addHandler('update-viewport', schedule)
    viewer.addHandler('resize', schedule)
    viewer.addHandler('open', schedule)
    schedule()
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      viewer.removeHandler('animation', schedule)
      viewer.removeHandler('update-viewport', schedule)
      viewer.removeHandler('resize', schedule)
      viewer.removeHandler('open', schedule)
    }
  }, [viewer])

  // ---------------------------------------------------------------- 命令式接口
  const toScreen = useCallback((x: number, y: number) => {
    const item = baseItemRef.current
    const instance = viewerRef.current
    if (!item || !instance) return null
    const point = item.imageToViewportCoordinates(x, y, true)
    const screen = instance.viewport.viewportToViewerElementCoordinates(point)
    return { x: screen.x, y: screen.y }
  }, [])

  const toImage = useCallback((offsetX: number, offsetY: number) => {
    const item = baseItemRef.current
    const instance = viewerRef.current
    if (!item || !instance) return null
    const point = instance.viewport.pointFromPixel(new OpenSeadragon.Point(offsetX, offsetY), true)
    const image = item.viewportToImageCoordinates(point, true)
    return { x: image.x, y: image.y }
  }, [])

  const fitRect = useCallback((rect: RoiRect, immediately = false) => {
    const item = baseItemRef.current
    const instance = viewerRef.current
    if (!item || !instance) return
    const bounds = item.imageToViewportRectangle(rect.x, rect.y, rect.width, rect.height, true)
    instance.viewport.fitBounds(bounds, immediately)
  }, [])

  const panToImage = useCallback((x: number, y: number) => {
    const item = baseItemRef.current
    const instance = viewerRef.current
    if (!item || !instance) return
    instance.viewport.panTo(item.imageToViewportCoordinates(x, y))
  }, [])

  const zoomBy = useCallback((factor: number) => {
    const instance = viewerRef.current
    if (!instance) return
    instance.viewport.zoomBy(factor)
    instance.viewport.applyConstraints()
  }, [])

  const exportPng = useCallback(async (filename: string) => {
    const instance = viewerRef.current
    if (!instance) return false
    const canvas = instance.drawer.canvas
    if (!(canvas instanceof HTMLCanvasElement)) {
      pushToast('当前渲染器不支持导出图片', 'error')
      return false
    }
    try {
      const width = canvas.width
      const height = canvas.height
      if (!width || !height) throw new Error('切片图像尚未加载')
      const output = document.createElement('canvas')
      output.width = width
      output.height = height
      const ctx = output.getContext('2d')
      if (!ctx) throw new Error('无法创建导出画布')
      ctx.drawImage(canvas, 0, 0, width, height)
      for (const svg of [annotationSvgRef.current, coverageSvgRef.current, vectorSvgRef.current, roiSvgRef.current]) {
        if (!svg) continue
        ctx.save()
        if (svg === vectorSvgRef.current) {
          if (compare) { ctx.beginPath(); ctx.rect(width * split / 100, 0, width * (1 - split / 100), height); ctx.clip() }
          if (roi && stageRef.current) {
            const p = toScreen(roi.x, roi.y)
            const q = toScreen(roi.x + roi.width, roi.y + roi.height)
            if (p && q) {
              const sx = width / stageRef.current.clientWidth, sy = height / stageRef.current.clientHeight
              ctx.beginPath(); ctx.rect(p.x * sx, p.y * sy, (q.x - p.x) * sx, (q.y - p.y) * sy); ctx.clip()
            }
          }
        }
        await drawSvg(ctx, svg, width, height)
        ctx.restore()
      }
      const blob = await new Promise<Blob>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('图像编码超时')), 8000)
        output.toBlob((value) => { window.clearTimeout(timer); value ? resolve(value) : reject(new Error('图像编码失败')) }, 'image/png')
      })
      downloadBlob(blob, filename)
      return true
    } catch (error) {
      pushToast(
        error instanceof Error && error.name === 'SecurityError'
          ? '导出失败：画布包含跨域瓦片'
          : '导出当前视图失败',
        'error',
      )
      return false
    }
  }, [roi, compare, split, toScreen])

  useEffect(() => {
    const api: ViewerApi = {
      zoomIn: () => zoomBy(1.4),
      zoomOut: () => zoomBy(1 / 1.4),
      fitWindow: () => viewerRef.current?.viewport.goHome(false),
      goHome: () => viewerRef.current?.viewport.goHome(true),
      fitRect,
      panToImage,
      toImage,
      toScreen,
      exportPng,
    }
    apiRef.current = api
    return () => {
      if (apiRef.current === api) apiRef.current = null
    }
  }, [apiRef, fitRect, panToImage, toImage, toScreen, exportPng, zoomBy])

  // ---------------------------------------------------------------- 渲染
  const query = (result?.summary?.query as { x: number; y: number; size: number } | undefined) ?? null
  const showVector = overlayVisible && result?.kind === 'similar_patches' && isSimilarVector(vector)
  const stainBounds = overlayVisible ? partialStainBounds(result, slide) : null

  const handleSelectMatch = (match: SimilarMatch) => {
    fitRect({ x: match.x, y: match.y, width: match.size, height: match.size })
  }

  return (
    <div ref={stageRef} className="relative h-full w-full overflow-hidden bg-canvas">
      <div ref={containerRef} className="absolute inset-0" />

      <AnnotationLayer svgRef={annotationSvgRef} info={info} annotations={annotations} />

      {stainBounds && info ? <svg ref={coverageSvgRef} role="img" aria-label={t('已分析区域边界')} className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${info.width} ${info.height}`}>
        <rect x={(stainBounds.x - info.bounds.x) * info.pxPerLevel0} y={(stainBounds.y - info.bounds.y) * info.pxPerLevel0}
          width={stainBounds.width * info.pxPerLevel0} height={stainBounds.height * info.pxPerLevel0}
          fill="none" stroke="#d97706" strokeWidth="2" strokeDasharray="6 4" />
      </svg> : null}

      <div
        className="pointer-events-none absolute inset-0"
        style={compare ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined}
      >
        <VectorLayer
          svgRef={vectorSvgRef}
          viewer={viewer}
          roi={roi}
          info={info}
          vector={isSimilarVector(vector) ? vector : null}
          visible={showVector}
          query={isSimilarVector(vector) ? query : null}
          onSelectMatch={handleSelectMatch}
        />
      </div>

      <RoiLayer
        svgRef={roiSvgRef}
        info={info}
        roi={roi}
        roiTool={roiTool}
        slide={slide}
        apiRef={apiRef}
        onRoiChange={onRoiChange}
      />

      {t(compare ? <CompareDivider split={split} onSplitChange={onSplitChange} stageRef={stageRef} /> : null)}

      {t(info ? (
        <div className="pointer-events-none absolute bottom-14 left-3 z-10 rounded-lg bg-canvas/85 px-2.5 py-1 font-mono text-[11px] text-sand-100">
          <span className="tabular-nums">{formatMagnification(info.pxPerLevel0)}×</span>
          {t(slide.mpp_x ? (
            <span className="ml-2 text-sand-300">
              {t((slide.mpp_x / info.pxPerLevel0).toFixed(3))} µm/px
            </span>
          ) : null)}
        </div>
      ) : null)}

      {t(nucleiTruncated ? (
        <div className="pointer-events-none absolute left-3 top-12 z-10 rounded-lg border border-amber-400/40 bg-canvas/85 px-2.5 py-1 text-[11px] text-amber-200">
          {t('当前视野细胞超过显示上限，按模型分数绘制前')}{MAX_NUCLEI}{t('个；缩放或平移会重新选择，统计包含全部实例。')}</div>
      ) : null)}

      <ScaleBar info={info} mpp={slide.mpp_x} />
      <Minimap info={info} slide={slide} thumbnailUrl={source.thumbnailUrl()} onJump={panToImage} />
    </div>
  )
}
