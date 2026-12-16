import { DEFAULT_MODELS, ANALYSIS_MODELS, type ShowcaseModel } from './types'

export function isBaseKind(kind: string): boolean {
  return DEFAULT_MODELS.some(model => model.kind === kind)
}

export function primaryModels(models: ShowcaseModel[]): ShowcaseModel[] {
  return DEFAULT_MODELS.map(fallback => models.find(model => model.kind === fallback.kind) || fallback)
}

/** Preserve CMS keys, while accepting stable capability keys in saved links. */
export function resolveModel(models: ShowcaseModel[], selection: string): ShowcaseModel | null {
  const direct = models.find(model => model.key === selection)
  if (direct) return direct
  // CMS links can use a hyphenated task name even when only the built-in
  // catalog is available. An explicit CMS key above always takes priority.
  const kind = ANALYSIS_MODELS.find(model => model.key === selection)?.kind || selection.replace(/-/g, '_')
  return models.find(model => model.kind === kind) || models.find(model => model.kind === 'tissue_semantic') || models[0] || null
}
