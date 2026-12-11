/** A saved-result slideshow has no camera API: switching layers must preserve the view. */
export function createModelPlayback(
  select: (key: string) => void,
  onRunning: (running: boolean) => void,
  clock = {
    schedule: (callback: () => void, delay: number) => window.setTimeout(callback, delay),
    cancel: (id: number) => window.clearTimeout(id),
  },
) {
  let timer: number | undefined
  let generation = 0
  const stop = () => {
    generation++
    if (timer !== undefined) clock.cancel(timer)
    timer = undefined
    onRunning(false)
  }
  const start = (savedKeys: string[], activeKey: string) => {
    stop()
    const keys = [...new Set(savedKeys)]
    if (keys.length < 2) return
    const first = Math.max(0, keys.indexOf(activeKey))
    const order = [...keys.slice(first), ...keys.slice(0, first)]
    const run = ++generation
    let index = 0
    onRunning(true)
    const show = () => {
      if (run !== generation) return
      select(order[index])
      if (run !== generation) return
      timer = clock.schedule(() => {
        if (run !== generation) return
        timer = undefined
        if (++index === order.length) stop()
        else show()
      }, 4000)
    }
    show()
  }
  return { start, stop }
}
