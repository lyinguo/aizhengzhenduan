import assert from 'node:assert/strict'
import test from 'node:test'
import { progressInfo, comparisonScale, formatScore, lowerBetter } from '../apps/web/src/lib/evaluationProgress.ts'

test('counts completed model passes without inflating the test sample size', () => {
  const p = { phase:'current', test_samples:100, compare:true, current:50, baseline:0 }
  assert.equal(progressInfo('running',p).percent,25)
  assert.equal(progressInfo('running',{...p,compare:false}).percent,50)
  assert.equal(progressInfo('running',{...p,current:100,baseline:20,phase:'baseline'}).percent,60)
  assert.equal(progressInfo('running').percent,null)
  assert.equal(progressInfo('queued',undefined).phase,'queued')
})

test('uses comparable scales, thresholds and native units including negative PSNR', () => {
  assert.equal(formatScore('psnr',17.2653),'17.27 dB')
  assert.equal(formatScore('mae',.044026),'0.0440')
  assert.equal(formatScore('dice',.825),'82.50%')
  assert.equal(formatScore('dice',null),'—')
  assert.equal(lowerBetter('mae'),true)
  assert.equal(lowerBetter('psnr'),false)
  const scale=comparisonScale('psnr',[-5,5,15])
  assert.deepEqual([-5,5,15].map(scale),[0,50,100])
  assert.equal(comparisonScale('mae',[0,0])(0),0)
  assert.equal(comparisonScale('dice',[.1,.3])(.3),30)
})
