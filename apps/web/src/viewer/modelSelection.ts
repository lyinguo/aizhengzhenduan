import { DEFAULT_MODELS, type ShowcaseModel } from './types'

/** Preserve CMS keys, while accepting stable capability keys in saved links. */
export function resolveModel(models: ShowcaseModel[], selection: string): ShowcaseModel | null {
  const direct = models.find(model => model.key === selection)
  if (direct) return direct
  const kind = DEFAULT_MODELS.find(model => model.key === selection)?.kind || selection
  return models.find(model => model.kind === kind) || models[0] || null
}
