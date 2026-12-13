/**
 * 瓦片源构造：原图 DZI 金字塔与结果叠加层金字塔。
 * 世界坐标统一为 level 0 像素（addTiledImage 时用 slide.width 作为世界宽度）。
 */
import OpenSeadragon from 'openseadragon'
import { tileCache } from '../lib/pageCache'
import type { IntensityRange, OverlayManifest, ViewerSlide, ViewerSource } from './types'

// The installed OSD typings predate the 5.x ImageJob hooks.
type TileJob = {
  src: string
  userData: { cancelled?: boolean }
  finish: (image: HTMLImageElement | null, request: null, error?: string) => void
}

function loadTile(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    const finish = (ok: boolean) => {
      image.onload = image.onerror = image.onabort = null
      if (ok) resolve(image)
      else reject(new Error('Tile unavailable'))
    }
    image.onload = () => finish(true)
    image.onerror = image.onabort = () => finish(false)
    image.src = src
  })
}

// Use the full URL, including job, class filter, intensity range and render format.
// Keep the decoded image independent of OSD's short-lived viewer and canvas.
const tileDownloads = {
  downloadTileStart(job: TileJob) {
    tileCache.load(job.src, () => loadTile(job.src), image => image.naturalWidth * image.naturalHeight * 4)
      .then(image => {
        if (!job.userData.cancelled) job.finish(image, null)
      }, () => {
        if (!job.userData.cancelled) job.finish(null, null, 'Tile unavailable')
      })
  },
  downloadTileAbort(job: TileJob) {
    // Another layer or a reopened viewer may be waiting on the same request.
    job.userData.cancelled = true
  },
}

/** 原图瓦片源：尺寸与层级来自后端 slide_levels()。 */
export function createBaseTileSource(source: ViewerSource, slide: ViewerSlide): OpenSeadragon.TileSource {
  return new OpenSeadragon.TileSource({
    ...tileDownloads,
    width: slide.width,
    height: slide.height,
    tileSize: slide.levels.tile_size,
    tileOverlap: slide.levels.overlap,
    minLevel: 0,
    maxLevel: slide.levels.zmax,
    getTileUrl: (z: number, x: number, y: number) => source.tileUrl(z, x, y),
  })
}

/**
 * 叠加层瓦片源：层级编号与后端 overlay/{z}/{x}_{y}.png 一致（max_level 即分析层 a）。
 * 可见类别拼入 classes 查询参数；类别变化时必须重建图层（URL 变了）。
 */
export function createOverlayTileSource(
  source: ViewerSource,
  jobId: string,
  overlay: OverlayManifest,
  classes: string[],
  intensityRange?: IntensityRange | null,
): OpenSeadragon.TileSource {
  return new OpenSeadragon.TileSource({
    ...tileDownloads,
    width: overlay.width,
    height: overlay.height,
    tileSize: overlay.tile_size,
    tileOverlap: 0,
    minLevel: 0,
    maxLevel: overlay.max_level,
    getTileUrl: (z: number, x: number, y: number) => source.overlayUrl(jobId, z, x, y, classes, intensityRange),
  })
}
