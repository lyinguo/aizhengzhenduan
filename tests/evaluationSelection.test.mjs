// node --experimental-strip-types --test tests/evaluationSelection.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluationChoices, evaluationUrl } from '../apps/web/src/lib/evaluationSelection.ts'

const version = (id, extra = {}) => ({
  id, status: 'ready', weights_state: 'verified-local', source: 'trained',
  params: { dataset_revision_id: 'revision-' + id }, ...extra,
})
const tissue = {
  id: 'tissue', kind: 'tissue_semantic', adapter: 'resnet18', contract: { training_modes: ['head'] },
  versions: [version('new'), version('old'), version('archived', { status: 'archived' })],
}
const shg = {
  ...tissue, id: 'shg', kind: 'virtual_shg', adapter: 'shg_generator',
  versions: [version('tuned'), version('base', { source: 'pretrained' })],
}
const choose = (context, models = [tissue, shg]) =>
  evaluationChoices(models, new URL(evaluationUrl(context), 'http://localhost').searchParams)

test('specific version wins even when it is not the most recent one', () => {
  assert.equal(choose({ version: 'old' }).initial.id, 'old')
  assert.equal(choose({ modelId: 'tissue' }).initial.id, 'new')
  assert.equal(choose({ kind: 'virtual_shg' }).initial.id, 'tuned')
  assert.equal(evaluationUrl({ version: 'old', revision: 'a+b' }), '/console/evaluations?version=old&dataset_revision_id=a%2Bb')
})

test('a blocked version remains visible without silently evaluating a different version', () => {
  for (const id of ['base', 'archived']) {
    const result = choose({ version: id })
    assert.equal(result.initial.id, id)
    assert.ok(result.reason)
    assert.ok(!result.choices.some(v => v.id === id))
  }
  const missing = choose({ version: 'missing' })
  assert.ok(missing.reason)
  assert.equal(missing.initial, undefined)
})

test('shared classifier never switches a tumor request to a tissue evaluation', () => {
  const result = choose({ version: 'old', kind: 'tumor_heatmap' })
  assert.ok(result.reason)
  assert.deepEqual(result.choices, [])
  const tumor = version('tumor', { params: { lifecycle_kind: 'tumor_heatmap', dataset_revision_id: 't' } })
  assert.equal(choose({ kind: 'tumor_heatmap' }, [{ ...tissue, versions: [...tissue.versions, tumor] }]).initial.id, 'tumor')
})

test('generic entry and ambiguous categories require an explicit choice', () => {
  assert.equal(evaluationUrl({}), '/console/evaluations')
  assert.equal(choose({}).initial, undefined)
  const other = { ...tissue, id: 'other', versions: [version('second')] }
  assert.equal(choose({ kind: tissue.kind }, [tissue, other]).initial, undefined)
})
