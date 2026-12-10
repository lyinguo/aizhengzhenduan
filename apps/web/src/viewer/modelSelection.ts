import { DEFAULT_MODELS, ANALYSIS_MODELS, type ShowcaseModel, type JobResult } from './types'

export function primaryKind(kind: string): string {
  return kind === 'fine_tissue' || kind === 'lung_segmentation' ? 'tissue_semantic' : kind
}

export function primaryModels(models: ShowcaseModel[]): ShowcaseModel[] {
  return DEFAULT_MODELS.map(fallback => models.find(model => model.kind === fallback.kind) || fallback)
}

export function groupModel(models: ShowcaseModel[], results: JobResult[], kind: string, activeKey = ''): ShowcaseModel {
  const candidates = models.filter(model => primaryKind(model.kind) === kind)
  return candidates.find(model => model.key === activeKey) || candidates.find(model => results.some(result => result.kind === model.kind)) ||
    candidates.find(model => model.kind === kind) || DEFAULT_MODELS.find(model => model.kind === kind)!
}

/** Preserve CMS keys, while accepting stable capability keys in saved links. */
export function resolveModel(models: ShowcaseModel[], selection: string): ShowcaseModel | null {
  const direct = models.find(model => model.key === selection)
  if (direct) return direct
  const kind = ANALYSIS_MODELS.find(model => model.key === selection)?.kind || selection
  return models.find(model => model.kind === kind) || models.find(model => model.kind === 'tissue_semantic') || models[0] || null
}
