/** Portal fragments always belong to the landing page, including from /viewer. */
export function portalLinkTarget(href: string): string {
  return href.startsWith('#') ? `/${href}` : href
}

/** Run after the landing content has mounted, including closing the mobile menu. */
export function schedulePortalScroll(hash: string): () => void {
  // The viewer manages its own initial scroll and preserves its view on model changes.
  if (hash === '#workspace') return () => {}

  let id: string
  try {
    id = decodeURIComponent(hash.replace(/^#/, ''))
  } catch {
    return () => {}
  }

  // Let the responsive header close and browser scroll anchoring settle first.
  // A smooth correction can otherwise race the menu's layout shift.
  let frame = window.requestAnimationFrame(() => {
    frame = window.requestAnimationFrame(() => {
      if (!id) {
        window.scrollTo({ top: 0, behavior: 'instant' })
      } else {
        document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'instant' })
      }
    })
  })
  return () => window.cancelAnimationFrame(frame)
}
