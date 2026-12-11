export type ViewerShortcut = 'escape' | 'play' | 'roi' | 'home' | 'in' | 'out' | null
export function viewerShortcut(event: { key: string; repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  context: { editing: boolean; interactive: boolean; dialog: boolean }): ViewerShortcut {
  if (event.key === 'Escape') return 'escape'
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || context.editing || context.dialog) return null
  const key = event.key.toLowerCase()
  if (key === ' ' && !context.interactive) return 'play'
  if (key === 'b') return 'roi'
  if (key === 'r' || key === '0') return 'home'
  if (key === '+' || key === '=') return 'in'
  if (key === '-' || key === '_') return 'out'
  return null
}
