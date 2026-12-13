// A trained version may be chosen explicitly. Never silently pick another training run.
export function trainingBases(models: any[], model: any, kind: string): any[] {
  if (!model) return []
  return models.filter((m) => m.kind === model.kind && m.adapter === model.adapter)
    .flatMap((m) => m.versions.filter((v: any) =>
      v.weights_state === 'verified-local' && v.status !== 'archived' &&
      (!v.params?.lifecycle_kind || v.params.lifecycle_kind === kind) &&
      ['input_size', 'normalization'].every((k) => v.params?.[k] == null || v.params[k] === model.contract[k]) &&
      (v.source === 'trained' || !['hovernext', 'bci_generator', 'shg_generator'].includes(model.adapter))
    ).map((v: any) => ({ ...v, model_name: m.name })))
}

export function trainingDataQuery(modelId: string, kind: string, mode: string, baseId: string, preset: boolean) {
  if (!modelId || !mode || (mode !== 'scratch' && !baseId)) return ''
  const params = new URLSearchParams({ model_id: modelId, kind })
  if (mode !== 'scratch') params.set('base_version_id', baseId)
  if (preset) params.set('preset_kind', kind)
  return '/lifecycle/training-data?' + params
}

export function preferredRevision(rows: any[], requested: string): string {
  // An explicit link must never silently submit a different dataset.
  if (requested) return rows.some((r) => r.id === requested) ? requested : ''
  return rows.find((r) => !r.synthetic)?.id || ''
}
