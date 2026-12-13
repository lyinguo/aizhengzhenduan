export type ViewerShortcut = 'escape' | 'play' | 'roi' | 'home' | 'in' | 'out' | 'undoRoi' | 'clearRoi' | null
export function viewerShortcut(event: { key: string; repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  context: { editing: boolean; interactive: boolean; dialog: boolean }): ViewerShortcut {
  if (event.key === 'Escape') return 'escape'
  if (event.repeat || event.altKey || context.editing || context.dialog) return null
  const key = event.key.toLowerCase()
  if (event.ctrlKey || event.metaKey) return key === 'z' && !event.shiftKey ? 'undoRoi' : null
  if (!event.shiftKey && (key === 'delete' || key === 'backspace')) return 'clearRoi'
  if (key === ' ' && !context.interactive) return 'play'
  if (key === 'b') return 'roi'
  if (key === 'r' || key === '0') return 'home'
  if (key === '+' || key === '=') return 'in'
  if (key === '-' || key === '_') return 'out'
  return null
}
