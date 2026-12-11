/**
 * 瓦片源构造：原图 DZI 金字塔与结果叠加层金字塔。
 * 世界坐标统一为 level 0 像素（addTiledImage 时用 slide.width 作为世界宽度）。
 */
import OpenSeadragon from 'openseadragon'
import type { IntensityRange, OverlayManifest, ViewerSlide, ViewerSource } from './types'

/** 原图瓦片源：尺寸与层级来自后端 slide_levels()。 */
export function createBaseTileSource(source: ViewerSource, slide: ViewerSlide): OpenSeadragon.TileSource {
  return new OpenSeadragon.TileSource({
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
    width: overlay.width,
    height: overlay.height,
    tileSize: overlay.tile_size,
    tileOverlap: 0,
    minLevel: 0,
    maxLevel: overlay.max_level,
    getTileUrl: (z: number, x: number, y: number) => source.overlayUrl(jobId, z, x, y, classes, intensityRange),
  })
}
