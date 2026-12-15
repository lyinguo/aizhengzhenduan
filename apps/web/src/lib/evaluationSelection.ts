type Context = { version?: string; kind?: string; modelId?: string; revision?: string }

export function evaluationUrl({ version, kind, modelId, revision }: Context) {
  const params = new URLSearchParams()
  if (version) params.set('version', version)
  if (kind) params.set('kind', kind)
  if (modelId) params.set('model_id', modelId)
  if (revision) params.set('dataset_revision_id', revision)
  return '/console/evaluations' + (params.size ? '?' + params.toString() : '')
}

function unavailable(model: any, version: any) {
  if (version.status === 'archived') return '这个版本已归档，请先恢复版本。'
  if (!model.contract.training_modes.length) return '这个模型暂不支持独立评估。'
  if (['shg_generator', 'bci_generator', 'hovernext'].includes(model.adapter) && version.source !== 'trained')
    return '请先完成微调。评估时会自动对比原始模型和微调版本。'
  // Registration makes a version selectable. Submission verifies its actual digest.
  if (!['verified-local', 'registered-local'].includes(version.weights_state)) return '请先在模型库检查本地权重。'
  if (version.source === 'trained' && !version.params?.dataset_revision_id)
    return '这个版本没有可追溯的训练数据版本，请选择完成微调的版本。'
  return ''
}

export function evaluationChoices(models: any[], search: URLSearchParams) {
  const requested = search.get('version')
  const kind = search.get('kind')
  const modelId = search.get('model_id')
  const all = models.flatMap((model) =>
    model.versions.map((v: any) => ({
      ...v, model, kind: v.params?.lifecycle_kind || model.kind, reason: unavailable(model, v),
    })),
  )
  const exact = all.find((v) => v.id === requested)
  const matching = all.filter((v) => (!kind || v.kind === kind) && (!modelId || v.model.id === modelId))
  const choices = matching.filter((v) => !v.reason)
  // The catalog orders each model's versions newest first. Never guess between different models.
  const singleModel = new Set(matching.map((v) => v.model.id)).size === 1
  const initial = requested
    ? exact
    : (modelId || kind) && singleModel ? choices[0] || matching[0] : undefined
  const mismatch = exact && !matching.includes(exact)
  const reason = mismatch
    ? '该版本不属于当前评估任务，请选择对应版本。'
    : initial?.reason || (requested && !exact ? '找不到所选版本，请重新选择。' : '')
  return { choices, initial, reason }
}
