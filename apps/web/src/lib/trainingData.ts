// A trained version may be chosen explicitly. Never silently pick another training run.
export function trainingBases(models: any[], model: any, kind: string, preset?: any): any[] {
  if (!model) return []
  // A loaded package has a separate path and digest from the inference registry.
  // Both the data lookup and the submission must check that exact local package.
  const localId = preset?.kind === kind && preset.model_id === model.id && preset.sha256 && !preset.error
    ? preset.version_id : undefined
  const dense = ['hovernext', 'bci_generator', 'shg_generator'].includes(model.adapter)
  return models.filter((m) => m.kind === model.kind && m.adapter === model.adapter)
    .flatMap((m) => m.versions.flatMap((v: any) => {
      const original = !!localId && model.id === m.id && v.id === localId
      if (v.status === 'archived' || (v.params?.lifecycle_kind && v.params.lifecycle_kind !== kind)) return []
      if (['input_size', 'normalization'].some((k) => v.params?.[k] != null && v.params[k] !== model.contract[k])) return []
      // Registered candidates are checked by training-data before any dataset can be selected.
      if (!original && (!['verified-local', 'registered-local'].includes(v.weights_state) || (dense && v.source !== 'trained'))) return []
      return [{ ...v, model_name: m.name, family: m.family, original }]
    }))
    .sort((a, b) => Number(b.original) - Number(a.original))
}

export function trainingDataQuery(modelId: string, kind: string, mode: string, baseId: string, preset: boolean) {
  if (!modelId || !mode || (mode !== 'scratch' && !baseId)) return ''
  const params = new URLSearchParams({ model_id: modelId, kind })
  if (mode !== 'scratch') params.set('base_version_id', baseId)
  if (preset && mode !== 'scratch') params.set('preset_kind', kind)
  return '/lifecycle/training-data?' + params
}

export function preferredRevision(rows: any[], requested: string): string {
  // An explicit link must never silently submit a different dataset.
  if (requested) return rows.some((r) => r.id === requested) ? requested : ''
  return rows.find((r) => !r.synthetic)?.id || ''
}
