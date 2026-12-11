/** Numeric measurements and protocol values must retain their units and exact text. */
export function isTechnicalDisplayValue(text: string): boolean {
  if (/^(?:rgb|rgba|cpu|cuda|mask|classes|heatmap)$/i.test(text.trim())) return true
  return /\d/.test(text) && /^(?:ROI\s+)?(?:\d+(?:[.,]\d+)*(?:e[-+]?\d+)?|[+\-−×x.·:()/%\s²³→]|µm|μm|um|mm|cm|px|ms|sec|s|mpp)+$/iu.test(text.trim())
}
