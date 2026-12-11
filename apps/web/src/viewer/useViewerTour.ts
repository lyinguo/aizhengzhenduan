import { useEffect, useMemo, useRef, useState } from 'react'
import type { JobResult, ShowcaseModel, ViewMode } from './types'
import { createModelPlayback } from './modelPlayback'

export const TOUR_PHASES = ['全景浏览', '细节探索', '结果揭示', '原图对照']

/** Top playback cycles saved models; camera navigation belongs to the separately started guide. */
export function useViewerTour(models: ShowcaseModel[], results: JobResult[], scopeKey: string, activeKey: string, mode: ViewMode,
  onModel: (key: string) => void, onMode: (mode: ViewMode) => void) {
  const [running, setRunning] = useState(false)
  const available = models.filter((model) => results.some((result) => result.kind === model.kind))
  const callback = useRef(onModel)
  callback.current = onModel
  const player = useMemo(() => createModelPlayback(key => callback.current(key), setRunning), [])
  const identity = `${scopeKey}:${available.map(model => model.key).join(',')}`
  useEffect(() => {
    player.stop()
    return player.stop
  }, [player, identity])
  const start = () => {
    if (available.length < 2) return
    if (mode === 'original') onMode('overlay')
    player.start(available.map(model => model.key), activeKey)
  }
  return { running, start, stop: player.stop, toggle: () => running ? player.stop() : start(), available: available.length > 1 }
}
