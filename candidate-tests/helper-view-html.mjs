// ILLUSTRATIVE HELPER VIEW ONLY. Draws strings produced by the actual helper.
// This is NOT the actual component, NOT a browser journey, NOT a homepage screenshot.
import { mkdirSync, writeFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (typeof nodeModule.stripTypeScriptTypes !== 'function') {
  console.log('NOT_RUN helper view: node:module.stripTypeScriptTypes unavailable')
  process.exit(0)
}
nodeModule.register('./ts-loader.mjs', import.meta.url)
const H = await import('@/lib/free-check-records-first')
const C = await import('@/lib/copy/canonical')
const O = await import('@/lib/free-check-outcome-contract')
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const metric = {
  version: 'ot-shared-metric/v1', metric: 'MEDIAN_ASSESSED_PER_BUILDING_SQFT', unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT',
  cohortRule: 'FREE_ELIGIBLE_POOL_MATCH_V1', stage: 'mailed', taxYear: 2026, subjectExcluded: true,
  subjectAssessedCentsPerBuildingSqft: 1200, subjectAssessedTotalCents: 3500000,
  comparableMedian: { unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT', status: 'COMPUTED', value: 1000, count: 5, minimumCount: 3 },
  sampleAdequacy: 'NOT_QUALIFIED', claims: 'ASSESSED_VALUES_ONLY_NO_MARKET_VALUE_NO_SAVINGS',
}
const common = { disclosure: C.CC_02, source: 'Cook County Open Data', preview: false, noAssessedValue: false }
const views = [
  ['Synthetic numeric input', H.recordsFirstView({ ...common, outcome: O.canonicalFreeCheckOutcome('insufficient_evidence', 'below_min_comparable_count'), sharedMetric: metric, insufficientComparisonMinimum: undefined })],
  ['Synthetic shortfall input', H.recordsFirstView({ ...common, outcome: O.canonicalFreeCheckOutcome('insufficient_evidence', 'no_comparables'), sharedMetric: null, insufficientComparisonMinimum: 3 })],
]
const L = H.RECORDS_FIRST_LABELS
const block = ([title, v]) => `<article><h2>${esc(title)}</h2><p>${esc(C.CC_02)}</p>` +
  (v.records.length ? `<h3>${esc(L.records)}</h3>${v.records.map((x) => `<p>${esc(x)}</p>`).join('')}` : '') +
  `<h3>${esc(L.limits)}</h3>${v.limits.map((x) => `<p>${esc(x)}</p>`).join('')}` +
  `<h3>${esc(L.conclusion)}</h3><p><strong>${esc(v.conclusion)}</strong></p></article>`
const html = `<!doctype html><meta charset="utf-8"><title>Illustrative helper view</title>` +
  `<p><strong>Illustrative helper view — NOT the actual component or browser journey. Synthetic inputs.</strong></p>` +
  views.map(block).join('')
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out')
mkdirSync(out, { recursive: true })
writeFileSync(path.join(out, 'records-first-helper-view.html'), html)
console.log('WROTE illustrative helper view: candidate-tests/out/records-first-helper-view.html')
