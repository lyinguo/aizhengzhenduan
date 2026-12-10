/** Read explicit CMS language pairs; never infer a translation from colors or IDs. */
export function bilingualPairs(value: unknown): Array<[string, string]> {
  const pairs = new Map<string, string>()
  const visit = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (!node || typeof node !== 'object') return
    const record = node as Record<string, unknown>
    for (const stem of ['name', 'title', 'label', 'description', 'body', 'tagline']) {
      const chinese = record[stem + '_zh'] ?? record[stem]
      const english = record[stem + '_en']
      if (typeof chinese === 'string' && typeof english === 'string' && /[\u3400-\u9fff]/.test(chinese) &&
          /[a-z]/i.test(english) && !/[\u3400-\u9fff]/.test(english)) pairs.set(chinese, english)
    }
    Object.values(record).forEach(visit)
  }
  visit(value)
  return Array.from(pairs)
}

const patterns = new WeakMap<object, { expression: RegExp; lookup: Map<string, string> }>()
export function chineseInlineTerms(text: string, dictionary: Record<string, string>): string {
  let compiled = patterns.get(dictionary)
  if (!compiled) {
    const lookup = new Map(Object.entries(dictionary).map(([chinese, english]) => [english.toLowerCase(), chinese]))
    const escaped = Array.from(lookup.keys()).sort((a, b) => b.length - a.length).map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    compiled = { lookup, expression: new RegExp('(?<![A-Za-z0-9_])(?:' + escaped.join('|') + ')(?![A-Za-z0-9_])', 'gi') }
    patterns.set(dictionary, compiled)
  }
  return text.replace(compiled.expression, value => compiled!.lookup.get(value.toLowerCase()) || value)
}
