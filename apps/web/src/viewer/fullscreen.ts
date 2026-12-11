/** Return false when the host browser disallows native fullscreen. */
export async function requestViewerFullscreen(target: HTMLElement, document: Document): Promise<boolean> {
  if (!target.requestFullscreen || document.fullscreenEnabled === false) return false
  try {
    await target.requestFullscreen()
    return document.fullscreenElement === target
  } catch { return false }
}
