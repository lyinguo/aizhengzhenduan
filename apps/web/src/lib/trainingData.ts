// Keep the server-side training checks authoritative. Only suggest an alternative
// when its task, preprocessing and fixed classes match the saved revision.
export function matchesTrainingVersion(r: any, kind: string, model: any) {
  const contract = model?.contract
  if (
    !contract?.training_modes?.length ||
    r.kind !== kind ||
    model.kind !== (kind === 'tumor_heatmap' ? 'tissue_semantic' : kind) ||
    r.state !== 'ready' ||
    r.validation?.state !== 'ready' ||
    r.validation.contains_wsi ||
    r.preprocess?.input_size !== contract.input_size ||
    r.preprocess?.normalization !== contract.normalization
  )
    return false
  if (r.validation.task !== 'classification') return true
  const labels = Object.keys(r.validation.labels || {})
  if (labels.length < 2 || (kind === 'tumor_heatmap' && !labels.includes('tumor'))) return false
  const same = (keys: string[]) => keys.length === labels.length && labels.every((label) => keys.includes(label))
  if (contract.labels?.length && !same(contract.labels)) return false
  return (
    !r.validation.split_labels ||
    ['train', 'val', 'test'].every((split) => same(r.validation.split_labels[split] || []))
  )
}

export function trainingChoices(datasets: any[], models: any[], presets: any[], kind: string, model: any) {
  const matching: any[] = [],
    alternatives: any[] = [],
    drafts: any[] = []
  for (const dataset of datasets) {
    if (['archived', 'deleted'].includes(dataset.state)) continue
    let hasMatch = false
    for (const r of dataset.revisions) {
      const entry = { ...r, dataset_name: dataset.name, dataset }
      if (matchesTrainingVersion(r, kind, model)) {
        matching.push(entry)
        hasMatch = true
        continue
      }
      const options = models.filter((m) => matchesTrainingVersion(r, r.kind, m))
      const preset = presets.find(
        (p) => p.kind === r.kind && p.version_id && options.some((m) => m.id === p.model_id),
      )
      const original = options.flatMap((m) =>
        m.versions
          .filter(
            (v: any) =>
              v.source === 'pretrained' && v.weights_state === 'verified-local' && v.status !== 'archived',
          )
          .map((v: any) => ({ model: m, version: v })),
      )
      // Never silently choose another user's trained checkpoint.
      const base = original.length === 1 ? original[0] : null
      const target = preset ? options.find((m) => m.id === preset.model_id) : base?.model || options[0]
      if (target) {
        alternatives.push({
          ...entry,
          target,
          baseId: preset?.version_id || base?.version.id || '',
          simple: !!preset,
        })
      }
    }
    if (!hasMatch && dataset.kind === kind) {
      drafts.push({ ...dataset, id: 'draft:' + dataset.id, dataset })
    }
  }
  return { matching, alternatives, drafts }
}
