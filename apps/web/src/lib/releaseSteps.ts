// The API remains authoritative for licensing, evaluation integrity, and publication.
export const demoOnly = (kind: string) => ['virtual_shg', 'virtual_her2', 'nuclei_segmentation'].includes(kind)
export const canAnalyze = (kind: string) => ['tissue_semantic', 'tumor_heatmap', 'fine_tissue', 'lung_segmentation'].includes(kind)
export const pendingRelease = (row: any) =>
  ['pending_review', 'approved'].includes(row.state)
export const coreKinds = ['tissue_semantic', 'virtual_shg', 'nuclei_segmentation', 'virtual_her2', 'tumor_heatmap']

export function latestResults(rows: any[]) {
  const index = new Map<string, any>()
  for (const row of rows) {
    const last = index.get(row.model_version_id)
    const seq = Number(row.policy?.request_sequence || 0)
    const prev = Number(last?.policy?.request_sequence || 0)
    if (
      !last ||
      seq > prev ||
      (seq === prev &&
        (row.created_at > last.created_at || (row.created_at === last.created_at && row.id > last.id)))
    )
      index.set(row.model_version_id, row)
  }
  return index
}

// Accept data from older cached pages while the API normalizes legacy results.
export const evaluationComplete = (state?: string) => ['completed', 'passed', 'rejected'].includes(state || '')

export function candidates(models: any[], evaluations: any[], environment: string) {
  const latest = latestResults(evaluations)
  return models
    .flatMap((m) =>
      m.versions.map((v: any) => ({
        ...v,
        model: m,
        kind: v.params?.lifecycle_kind || m.kind,
        evaluation: latest.get(v.id),
      })),
    )
    .filter(
      (v) =>
        evaluationComplete(v.evaluation?.state) &&
        v.status !== 'archived' &&
        v.weights_state === 'verified-local' &&
        (environment === 'portal_demo' || !demoOnly(v.kind)),
    )
}
// POST responses lack the display metadata that the history endpoint adds.
export function mergeRelease(rows: any[], row: any) {
  const found = rows.find((item) => item.id === row.id)
  return found
    ? rows.map((item) => item.id === row.id ? { ...item, ...row } : item)
    : [row, ...rows]
}

export function releaseAction(row: any, currentId?: string) {
  if (!row) return null
  if (row.state === 'pending_review') return row.checks?.preflight?.api_smoke ? 'approve' : 'check'
  if (row.state === 'approved') return 'list'
  if (row.state === 'listed') return 'publish'
  if (row.state === 'published' && currentId === row.id) return 'rollback'
  return null
}
export const actionName = {
  check: '检查模型',
  approve: '审核并上架',
  list: '上架模型',
  publish: '切换版本',
  rollback: '恢复上一版本',
}
export function actionBody(action: string, generation: number) {
  return ['publish', 'rollback'].includes(action) ? { expected_generation: generation } : {}
}
