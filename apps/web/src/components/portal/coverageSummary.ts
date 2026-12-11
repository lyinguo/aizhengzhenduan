import type { PortalDemoSlide, PortalOrgan } from './types'

export function coverageSummary(organs: PortalOrgan[], slides: PortalDemoSlide[]) {
  const cancerCodes = new Set(organs.flatMap(organ => (organ.cancer_types || []).map(cancer => cancer.code)))
  let research = 0, synthetic = 0
  for (const slide of slides) {
    const tags = slide.tags || []
    if (tags.includes('合成示例') || tags.includes('synthetic')) synthetic++
    else if (tags.includes('public-research') || tags.includes('NCI-GDC')) research++
  }
  return { organs: organs.length, cancerTypes: cancerCodes.size, slides: slides.length,
    research, synthetic, other: slides.length - research - synthetic }
}
