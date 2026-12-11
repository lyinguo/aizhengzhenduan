import { useCallback, useEffect, useRef, useState } from 'react'
import { requestViewerFullscreen } from './fullscreen'

export function useViewerFullscreen() {
  const ref = useRef<HTMLElement>(null)
  const [mode, setMode] = useState<'off' | 'native' | 'window'>('off')
  const pending = useRef(false)
  const alive = useRef(true)
  const exit = useCallback(async () => {
    if (document.fullscreenElement === ref.current) {
      try { await document.exitFullscreen() } catch { return }
    }
    if (alive.current) setMode('off')
  }, [])
  const toggle = async () => {
    if (pending.current) return
    if (mode !== 'off') { await exit(); return }
    const target = ref.current
    if (!target) return
    pending.current = true
    const native = await requestViewerFullscreen(target, document)
    pending.current = false
    if (alive.current) setMode(native ? 'native' : 'window')
  }
  useEffect(() => {
    alive.current = true
    const target = ref.current
    const changed = () => setMode(current => document.fullscreenElement === target ? 'native' : current === 'native' ? 'off' : current)
    document.addEventListener('fullscreenchange', changed)
    return () => {
      alive.current = false
      document.removeEventListener('fullscreenchange', changed)
      if (document.fullscreenElement === target) void document.exitFullscreen().catch(() => {})
    }
  }, [])
  useEffect(() => {
    if (mode === 'off') return
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') void exit() }
    window.addEventListener('keydown', escape)
    return () => {
      document.body.style.overflow = overflow
      window.removeEventListener('keydown', escape)
    }
  }, [mode, exit])
  return { ref, active: mode !== 'off', mode, toggle, exit }
}
