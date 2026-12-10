import { useCallback, useEffect, useRef, useState } from 'react'
import type { JobResult, RoiRect, ShowcaseModel, ViewerApi, ViewerSlide, ViewMode } from './types'

export const TOUR_PHASES = ['全景浏览', '细节探索', '结果揭示', '原图对照']

export function useViewerTour(models: ShowcaseModel[], results: JobResult[], slide: ViewerSlide | null, roi: RoiRect | null,
  apiRef: React.MutableRefObject<ViewerApi | null>, onModel: (key: string) => void, onMode: (mode: ViewMode) => void) {
  const [running, setRunning] = useState(false)
  const [step, setStep] = useState(0)
  const available = models.filter((model) => results.some((result) => result.kind === model.kind))
  const callbacks = useRef({ onModel, onMode, available, roi, slide })
  callbacks.current = { onModel, onMode, available, roi, slide }
  const identity = `${slide?.id}:${available.map((m) => m.key).join(',')}`
  useEffect(() => { setRunning(false); setStep(0) }, [identity])
  useEffect(() => {
    if (!running) return
    const state = callbacks.current
    const model = state.available[Math.floor(step / 4)]
    if (!model || !state.slide) { setRunning(false); return }
    const phase = step % 4
    state.onModel(model.key)
    state.onMode(phase < 2 ? 'original' : phase === 2 ? 'overlay' : 'compare')
    if (state.roi) apiRef.current?.fitRect(state.roi)
    else if (phase === 0) apiRef.current?.fitWindow()
    else if (phase === 1) apiRef.current?.fitRect({ x: state.slide.width / 3, y: state.slide.height / 3, width: state.slide.width / 3, height: state.slide.height / 3 })
    const timer = window.setTimeout(() => {
      if (step + 1 >= state.available.length * 4) setRunning(false)
      else setStep((value) => value + 1)
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [running, step, apiRef])
  const start = useCallback(() => { setStep(0); setRunning(true) }, [])
  const stop = useCallback(() => setRunning(false), [])
  return { running, step, start, stop, toggle: () => setRunning((value) => !value),
    seek: (phase: number) => { setStep(Math.floor(step / 4) * 4 + phase); setRunning(true) },
    label: `${available[Math.floor(step / 4)]?.title || ''} · ${TOUR_PHASES[step % 4]}`, available: available.length > 0 }
}
