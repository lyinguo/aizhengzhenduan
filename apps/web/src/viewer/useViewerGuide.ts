import { useEffect, useMemo, useRef, useState } from 'react'
import { createGuidePlayback, type GuideState } from './guidePlayback'

export function useViewerGuide(scope: string, available: boolean, apply: (phase: number) => void) {
  const [state, setState] = useState<GuideState>({ phase: -1, running: false, finished: false })
  const callback = useRef(apply)
  callback.current = apply
  const player = useMemo(() => createGuidePlayback(phase => callback.current(phase), setState), [])
  useEffect(() => { player.stop(); return player.stop }, [player, scope, available])
  return { ...state, ...player, available, toggle: () => state.running ? player.pause() : available && player.play() }
}
