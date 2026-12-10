/** 标注层（项目模式）：rectangle / polygon / measurement，颜色取自标注的 color 字段。 */
import type { AnnotationItem, ViewportInfo } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


const DEFAULT_COLOR = '#F2A03D'

interface AnnotationLayerProps {
  svgRef: React.RefObject<SVGSVGElement>
  info: ViewportInfo | null
  annotations: AnnotationItem[]
}

export default function AnnotationLayer({ svgRef, info, annotations }: AnnotationLayerProps) {
  useI18n()
  if (!info || !annotations.length) return null
  const { bounds, pxPerLevel0, width, height } = info
  const unit = 1 / pxPerLevel0
  const labelHeight = 15 * unit

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      className="pointer-events-none absolute inset-0 h-full w-full"
      width={width}
      height={height}
      viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {t(annotations.map((annotation) => {
        const color = annotation.color || DEFAULT_COLOR
        const geometry = annotation.geometry || {}
        const points = geometry.points || []
        let anchor: { x: number; y: number } | null = null
        let shape: JSX.Element | null = null

        if (
          annotation.type === 'rectangle' &&
          geometry.min_x !== undefined &&
          geometry.min_y !== undefined &&
          geometry.max_x !== undefined &&
          geometry.max_y !== undefined
        ) {
          anchor = { x: geometry.min_x, y: geometry.min_y }
          shape = (
            <rect
              x={geometry.min_x}
              y={geometry.min_y}
              width={Math.max(0, geometry.max_x - geometry.min_x)}
              height={Math.max(0, geometry.max_y - geometry.min_y)}
              fill={color}
              fillOpacity={0.06}
              stroke={color}
              strokeWidth={1.6}
              vectorEffect="non-scaling-stroke"
            />
          )
        } else if (annotation.type === 'polygon' && points.length >= 3) {
          anchor = { x: points[0][0], y: points[0][1] }
          shape = (
            <polygon
              points={points.map((point) => `${point[0]},${point[1]}`).join(' ')}
              fill={color}
              fillOpacity={0.06}
              stroke={color}
              strokeWidth={1.6}
              vectorEffect="non-scaling-stroke"
            />
          )
        } else if (points.length >= 2) {
          anchor = { x: points[0][0], y: points[0][1] }
          shape = (
            <polyline
              points={points.map((point) => `${point[0]},${point[1]}`).join(' ')}
              fill="none"
              stroke={color}
              strokeWidth={1.8}
              strokeDasharray="5 3"
              vectorEffect="non-scaling-stroke"
            />
          )
        }

        if (!shape) return null
        return (
          <g key={annotation.id}>
            {t(shape)}
            {t(annotation.label && anchor ? (
              <g transform={`translate(${anchor.x}, ${anchor.y})`}>
                <rect
                  x={0}
                  y={-labelHeight}
                  width={Math.max(40, annotation.label.length * 11 + 10) * unit}
                  height={labelHeight}
                  fill={color}
                  fillOpacity={0.9}
                />
                <text
                  x={5 * unit}
                  y={-4 * unit}
                  fontSize={10.5 * unit}
                  fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
                  fill="#141B20"
                >
                  {t(annotation.label)}
                </text>
              </g>
            ) : null)}
          </g>
        )
      }))}
    </svg>
  )
}
