export interface GuideState { phase: number; running: boolean; finished: boolean }
/** An explicitly started camera guide, separate from the model-only slideshow. */
export function createGuidePlayback(apply: (phase: number) => void, changed: (state: GuideState) => void,
  clock = { now: () => Date.now(), schedule: (callback: () => void, delay: number) => window.setTimeout(callback, delay), cancel: (id: number) => window.clearTimeout(id) }) {
  let phase = -1, running = false, finished = false, remaining = 5000, began = 0, generation = 0
  let timer: number | undefined
  const notify = () => changed({ phase, running, finished })
  const cancel = () => { generation++; if (timer !== undefined) clock.cancel(timer); timer = undefined }
  const schedule = () => {
    const run = ++generation
    began = clock.now()
    timer = clock.schedule(() => {
      if (run !== generation || !running) return
      timer = undefined
      if (phase === 3) { running = false; finished = true; notify(); return }
      phase++; remaining = 5000; apply(phase)
      if (run !== generation || !running) return
      notify(); schedule()
    }, remaining)
  }
  const pause = () => {
    if (running) remaining = Math.max(0, remaining - (clock.now() - began))
    cancel(); running = false; notify()
  }
  const stop = () => { cancel(); phase = -1; running = false; finished = false; remaining = 5000; notify() }
  const play = () => {
    if (running) return
    running = true
    if (phase < 0 || finished) { phase = 0; finished = false; remaining = 5000; apply(phase) }
    if (!running) return
    notify(); schedule()
  }
  const select = (next: number) => {
    if (!Number.isInteger(next) || next < 0 || next > 3) return
    cancel(); running = false; finished = false; remaining = 5000; phase = next; apply(phase); notify()
  }
  return { play, pause, stop, select }
}
