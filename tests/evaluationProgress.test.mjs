import assert from 'node:assert/strict'
import test from 'node:test'
import { progressInfo, comparisonScale, formatScore, lowerBetter, metricChange, metricChecks, repeatsMae } from '../apps/web/src/lib/evaluationProgress.ts'

test('report shows each metric once and distinguishes improvement from release checks', () => {
  const report = {score_key:'psnr', baseline:{psnr:17.45,mae:.0793}, gates:{mae:true,psnr:false,baseline_regression:false}}
  assert.equal(metricChange('mae',.044,report.baseline.mae).label,'改善')
  assert.equal(metricChange('psnr',17.27,report.baseline.psnr).label,'变差')
  assert.deepEqual(metricChecks('psnr',report),{absolute:false,relative:false,passed:false})
  assert.deepEqual(metricChecks('mae',report),{absolute:true,relative:undefined,passed:true})
  assert.equal(metricChecks('loss',report).passed,undefined)
  assert.equal(metricChange('loss',.2,.1).label,'变差')
  assert.equal(metricChange('loss',.1,.1).label,'持平')
  assert.equal(metricChange('macro_f1',.8,undefined),null)
  assert.equal(metricChange('dice',.55,.5).label,'改善')
  assert.equal(metricChecks('dice',{gates:{dice:false}}).passed,false)
  const check = {score_key:'accuracy',baseline:{accuracy:.85},gates:{accuracy:true,baseline_regression:true}}
  assert.equal(metricChange('accuracy',.84,.85).label,'变差')
  assert.equal(metricChecks('accuracy',check).passed,true)
  check.gates.baseline_regression=false
  assert.equal(metricChecks('accuracy',check).passed,false)
  assert.equal(metricChecks('accuracy',{...check,baseline:null}).relative,undefined)
})

test('only deduplicate matching L1 and MAE values', () => {
  assert.ok(repeatsMae({loss:.04402629814,mae:.04402629802}))
  assert.equal(repeatsMae({loss:.088,mae:.044}),false)
  assert.equal(repeatsMae({loss:0}),false)
  assert.equal(repeatsMae(null),false)
})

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
