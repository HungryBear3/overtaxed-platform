// Offline candidate checks. Node builtins only. Run: node candidate-tests/run.mjs
// Categories are reported separately and never merged:
//   helper    = ACTUAL pure modules executed (types stripped by node:module)
//   static    = source-text inspection of wiring; NOT component rendering
//   base      = byte comparison against ../base
//   component / browser / hook = NOT_RUN (no React, DOM or browser available)
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const base = path.resolve(root, '..', 'base')
const results = []
function test(cat, name, fn) {
  try {
    const out = fn()
    if (typeof out === 'string' && out.startsWith('NOT_RUN')) results.push([cat, 'NOT_RUN', name, out.slice(8).trim()])
    else results.push([cat, 'PASS', name, ''])
  } catch (e) {
    results.push([cat, 'FAIL', name, e && e.message ? e.message : String(e)])
  }
}
const notRun = (cat, name, why) => results.push([cat, 'NOT_RUN', name, why])
const read = (dir, rel) => readFileSync(path.join(dir, rel), 'utf8')
const BELOW = /\bbelow\b/i

// ── helper: actual modules ────────────────────────────────────────────────
if (typeof nodeModule.stripTypeScriptTypes !== 'function' || typeof nodeModule.register !== 'function') {
  notRun('helper', 'all helper tests', 'node:module.stripTypeScriptTypes/register unavailable in this Node')
} else {
  let H, C, O, K
  try {
    nodeModule.register('./ts-loader.mjs', import.meta.url)
    H = await import('@/lib/free-check-records-first')
    C = await import('@/lib/copy/canonical')
    O = await import('@/lib/free-check-outcome-contract')
    K = await import('@/lib/free-check-comparison-contract')
  } catch (e) {
    results.push(['helper', 'FAIL', 'load actual .ts modules', e && e.message ? e.message : String(e)])
  }
  if (H) {
    const SRC = 'Cook County Open Data'
    const outcome = (code, reason) => ({ ...O.canonicalFreeCheckOutcome(code, reason) })
    const ie = (reason) => outcome('insufficient_evidence', reason)
    const metric = (subject, median) => ({
      version: 'ot-shared-metric/v1', metric: 'MEDIAN_ASSESSED_PER_BUILDING_SQFT',
      unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT', cohortRule: 'FREE_ELIGIBLE_POOL_MATCH_V1',
      stage: 'mailed', taxYear: 2026, subjectExcluded: true,
      subjectAssessedCentsPerBuildingSqft: subject, subjectAssessedTotalCents: 3500000,
      comparableMedian: { unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT', status: 'COMPUTED', value: median, count: 5, minimumCount: 3 },
      sampleAdequacy: 'NOT_QUALIFIED', claims: 'ASSESSED_VALUES_ONLY_NO_MARKET_VALUE_NO_SAVINGS',
    })
    const input = (over = {}) => ({
      outcome: ie('below_min_comparable_count'), disclosure: C.CC_02, sharedMetric: metric(1200, 1000),
      comparisonEvidence: null, insufficientComparisonMinimum: undefined, noAssessedValue: false,
      source: SRC, preview: false, ...over,
    })
    const view = (over) => H.recordsFirstView(input(over))
    const allText = (v) => [...v.records, ...v.limits, v.conclusion]

    test('helper', 'labels exact', () => {
      assert.deepEqual({ ...H.RECORDS_FIRST_LABELS }, {
        records: 'What county records show', limits: 'What these records cannot tell us', conclusion: 'What this check concludes',
      })
    })
    for (const [name, s, m, suffix] of [['above', 1200, 1000, ': +20.0%'], ['equal', 1000, 1000, ': 0.0%'], ['negative', 800, 1000, ': -20.0%']]) {
      test('helper', `numeric ${name}: rows brief.subject, median, difference, subjectTotal; limits; CC_05`, () => {
        const sm = metric(s, m)
        const b = K.freeComparisonBrief(sm)
        const v = view({ sharedMetric: sm })
        assert.equal(v.kind, 'numeric')
        assert.deepEqual([...v.records], [b.subject, b.median, b.difference, b.subjectTotal])
        assert.ok(b.difference.endsWith(suffix), b.difference)
        assert.ok(!b.difference.includes('+0.0') && !b.difference.includes('-0.0'))
        assert.deepEqual([...v.limits], [b.adequacy, b.adequacyGloss, H.RECORDS_FIRST_DIFFERENCE_LIMIT])
        assert.equal(v.conclusion, C.CC_05)
        assert.equal(C.CC_05, 'Insufficient evidence')
        for (const t of allText(v)) assert.ok(!BELOW.test(t), 'directional below: ' + t)
        assert.ok(Object.isFrozen(v) && Object.isFrozen(v.records) && Object.isFrozen(v.limits))
      })
    }
    for (const reason of ['no_comparable_level', 'eligibility_policy_unsigned', 'below_min_comparable_count']) {
      test('helper', `numeric enters for insufficient_evidence:${reason} with valid metric`, () => {
        assert.equal(view({ outcome: ie(reason) })?.kind, 'numeric')
      })
    }
    test('helper', 'provenance only from describeComparisonEvidence', () => {
      const ev = { taxYear: 2026, candidateCount: 9, candidateAcceptedCount: 5, candidateExcludedCount: 1, retrievedAt: '2026-12-01T00:00:00Z' }
      assert.equal(view({ comparisonEvidence: ev }).provenance, K.describeComparisonEvidence(ev))
      assert.equal(view({ comparisonEvidence: { bogus: 1 } }).provenance, null)
    })
    const invalid = {
      'zero subject': (x) => { x.subjectAssessedCentsPerBuildingSqft = 0 },
      'negative subject': (x) => { x.subjectAssessedCentsPerBuildingSqft = -5 },
      'NaN subject': (x) => { x.subjectAssessedCentsPerBuildingSqft = NaN },
      'Infinity subject': (x) => { x.subjectAssessedCentsPerBuildingSqft = Infinity },
      'zero median': (x) => { x.comparableMedian.value = 0 },
      'negative median': (x) => { x.comparableMedian.value = -1 },
      'count under minimum': (x) => { x.comparableMedian.count = 2 },
      'minimumCount 2': (x) => { x.comparableMedian.minimumCount = 2; x.comparableMedian.count = 2 },
      'status not COMPUTED': (x) => { x.comparableMedian.status = 'ESTIMATED' },
      'missing median': (x) => { delete x.comparableMedian },
      'drifted claims': (x) => { x.claims = 'SAVINGS' },
    }
    for (const [name, mutate] of Object.entries(invalid)) {
      test('helper', `invalid metric (${name}) rejected; no shortfall inferred`, () => {
        const sm = metric(1200, 1000); mutate(sm)
        assert.equal(K.isFreeCheckSharedMetric(sm), false)
        assert.equal(view({ sharedMetric: sm }), null)
        assert.equal(view({ sharedMetric: sm, insufficientComparisonMinimum: 3 }), null)
        assert.equal(view({ outcome: ie('no_comparables'), sharedMetric: sm, insufficientComparisonMinimum: 3 }), null)
      })
    }
    test('helper', 'drifted or absent disclosure rejected (numeric and shortfall)', () => {
      for (const d of [C.CC_02 + ' ', C.CC_02.slice(0, -1), '', null, undefined, 42]) {
        assert.equal(view({ disclosure: d }), null)
        assert.equal(view({ disclosure: d, outcome: ie('no_comparables'), sharedMetric: null, insufficientComparisonMinimum: 3 }), null)
      }
    })
    test('helper', 'untrusted / non-insufficient outcomes rejected', () => {
      const base0 = ie('below_min_comparable_count')
      const bad = [
        { ...base0, headline: 'Insufficient evidence!' }, { ...base0, allowCheckout: true },
        { ...base0, showFigures: false }, { ...base0, reason: 'made_up' }, { ...base0, code: 'supportive' },
        outcome('supportive', null), outcome('not_supportive', 'below_evidence_threshold'),
        outcome('unsupported_property', 'multiple_pins'), ie('no_assessed_value'), null, undefined, 'insufficient_evidence',
      ]
      for (const o of bad) {
        assert.equal(view({ outcome: o }), null)
        assert.equal(view({ outcome: o, sharedMetric: null, insufficientComparisonMinimum: 3 }), null)
      }
    })
    for (const reason of ['no_comparables', 'below_min_comparable_count']) {
      test('helper', `proven shortfall (${reason}): one sentence, no figures, CC_05`, () => {
        const v = view({ outcome: ie(reason), sharedMetric: null, insufficientComparisonMinimum: 3 })
        assert.equal(v.kind, 'shortfall')
        assert.deepEqual([...v.records], [])
        assert.deepEqual([...v.limits], ['Fewer than 3 properties met the comparison rules, so this check shows no median and draws no conclusion about your property.'])
        assert.equal(v.conclusion, C.CC_05)
        assert.equal(v.provenance, null)
        for (const t of allText(v)) assert.ok(!BELOW.test(t))
      })
    }
    test('helper', 'unknown/unavailable: no inferred count', () => {
      for (const min of [undefined, null, 2, 4, '3']) {
        assert.equal(view({ outcome: ie('no_comparables'), sharedMetric: null, insufficientComparisonMinimum: min }), null)
      }
      assert.equal(view({ outcome: ie('no_comparables'), sharedMetric: undefined, insufficientComparisonMinimum: 3 }), null)
      assert.equal(view({ outcome: ie('no_comparable_level'), sharedMetric: null, insufficientComparisonMinimum: 3 }), null)
      assert.equal(view({ outcome: ie('eligibility_policy_unsigned'), sharedMetric: null, insufficientComparisonMinimum: 3 }), null)
      assert.equal(view({ outcome: ie('no_comparables'), sharedMetric: null, insufficientComparisonMinimum: 3, noAssessedValue: true }), null)
    })
    test('helper', 'preview excluded', () => {
      for (const over of [{ preview: true }, { preview: undefined }, { source: 'preview-noop' }, { source: undefined }, { source: 'cook county open data' }]) {
        assert.equal(view(over), null)
        assert.equal(view({ ...over, outcome: ie('no_comparables'), sharedMetric: null, insufficientComparisonMinimum: 3 }), null)
      }
    })
    test('helper', 'legacy payload excluded (no disclosure / no sharedMetric field)', () => {
      assert.equal(view({ disclosure: undefined }), null)
      assert.equal(view({ sharedMetric: undefined }), null)
    })
  }
}

// ── static: source wiring only (NOT rendering) ────────────────────────────
const fcrPath = 'components/check/FreeCheckResult.tsx'
const homePath = 'components/ot-design/HomePage.tsx'
const fcr = read(root, fcrPath)
const home = read(root, homePath)
const sec = read(root, 'components/check/RecordsFirstSection.tsx')
test('static', '/check computes recordsFirst via shared helper and section', () => {
  assert.match(fcr, /const recordsFirst = recordsFirstView\(recordsInput\)/)
  assert.match(fcr, /const recordsInput: RecordsFirstInput = \{[\s\S]*?disclosure: result\.disclosure,[\s\S]*?preview,\n  \}/)
  assert.ok(fcr.includes('<RecordsFirstSection view={recordsFirst} variant="check" />'))
})
test('static', '/check legacy branches kept behind !recordsFirst', () => {
  for (const s of ['{!recordsFirst && brief && (', '{!recordsFirst && <p className="text-2xl font-bold text-gray-900 mb-2">{headline}</p>}',
    '{!recordsFirst && comparisonUnavailable && (', '{!recordsFirst && brief && outcome?.code === "insufficient_evidence" && (',
    'data-testid="free-comparison-brief"', 'data-testid="free-comparison-unavailable"']) assert.ok(fcr.includes(s), s)
})
test('static', '/check order: CC_02 element < sourceCaveat < records-first section', () => {
  const a = fcr.indexOf('role="note">{CC_02}</p>')
  const b = fcr.indexOf('{result.sourceCaveat}</p>')
  const c = fcr.indexOf('<RecordsFirstSection view={recordsFirst}')
  assert.ok(a > 0 && a < b && b < c)
})
test('static', 'homepage carries helper state from normalizeCheckResult', () => {
  assert.match(home, /recordsFirst: recordsFirstView\(recordsInput\),/)
  assert.match(home, /const recordsInput = \{[\s\S]*?disclosure: r\.disclosure,[\s\S]*?preview,\n  \};/)
  assert.ok(home.includes('recordsFirst: RecordsFirstView | null;'))
})
test('static', 'homepage order: disclosure element < records-first section; legacy/preview retained', () => {
  const a = home.indexOf('<p className="ot-result-altline" role="note">{CC_02}</p>')
  assert.ok(!/\{result\.disclosure\}/.test(home), 'homepage must not render the wire disclosure')
  const b = home.indexOf('<RecordsFirstSection view={result.recordsFirst} variant="home" />')
  assert.ok(a > 0 && a < b)
  for (const s of ['ot-result-savings-label', 'Preview sample — this is not a Cook County lookup', 'data-testid="free-comparison-brief"',
    '{!result.recordsFirst && result.comparisonUnavailable && (', '{!result.recordsFirst && result.comparisonBrief && (']) assert.ok(home.includes(s), s)
})
test('static', 'section order: records label < limits label < conclusion label', () => {
  const a = sec.indexOf('RECORDS_FIRST_LABELS.records'), b = sec.indexOf('RECORDS_FIRST_LABELS.limits'), c = sec.indexOf('RECORDS_FIRST_LABELS.conclusion')
  assert.ok(a > 0 && a < b && b < c)
})
test('static', 'homepage stale-response guards still present in source (text only)', () => {
  assert.equal(home.split('if (seq !== requestSeq.current || !request.isCurrent()) return;').length - 1, 2)
})
const formPath = 'components/check/FreeCheckForm.tsx'
const chromePath = 'components/ot-design/SiteChrome.tsx'
const form = read(root, formPath)
const chrome = read(root, chromePath)
const occurrences = (src, s) => src.split(s).length - 1
test('static', 'cancellation guards retained on /check, hero and sticky (text only)', () => {
  assert.equal(occurrences(form, 'if (!request.isCurrent()) return'), 2)
  assert.ok(form.includes('request.finish()'))
  assert.equal(occurrences(chrome, 'if (seq !== requestSeq.current || !request.isCurrent()) return;'), 2)
  assert.ok(home.includes('} finally { request.finish(); }') && chrome.includes('} finally { request.finish(); }'))
  for (const src of [form, home, chrome]) assert.ok(src.includes('signal: request.signal,'))
})
test('static', 'free-check request bodies unchanged (text only)', () => {
  for (const s of ['{ ...freeCheckMeasurementRequestFields(), pin: pin.trim().replace(', 'address: address.trim(),', 'city: city.trim() || undefined,', '...(selectedPin ? { selectedPin, selectedAddress } : {}),']) assert.ok(form.includes(s), s)
  for (const s of ['? { mode, pin }', ': { mode, address, ...(selectedPin ? { selectedPin, selectedAddress } : {}) };', 'body: JSON.stringify({ ...freeCheckMeasurementRequestFields(), ...lookup }),']) assert.ok(home.includes(s), s)
  assert.ok(chrome.includes('body: JSON.stringify({ ...freeCheckMeasurementRequestFields(), address: addr, mode: "address" }),'))
})
test('static', 'display trust: /check flat contract precedes publication; homepage requires exact CC_02', () => {
  const guard = form.indexOf('if (!isFlatFreeCheckSuccess(data))')
  assert.ok(guard > 0 && guard < form.indexOf('analytics.freeCheckCompleted(') && guard < form.indexOf('onResult(data)'))
  assert.ok(!form.includes('data?.result'))
  assert.ok(home.includes('const disclosureTrusted = r.disclosure === CC_02;'))
})

// ── base: byte comparison against ../base ─────────────────────────────────
if (!existsSync(base)) {
  notRun('base', 'protected files and canOffer comparison', '../base not found')
} else {
  const protectedFiles = ['lib/free-check-comparison-contract.ts', 'lib/free-check-outcome-contract.ts', 'lib/copy/canonical.ts',
    'components/check/KeepCheck.tsx', 'app/api/free-check/route.ts']
  for (const rel of protectedFiles) {
    test('base', `unchanged: ${rel}`, () => {
      if (!existsSync(path.join(base, rel))) return 'NOT_RUN absent from ../base'
      assert.ok(existsSync(path.join(root, rel)), 'missing in candidate')
      assert.ok(readFileSync(path.join(root, rel)).equals(readFileSync(path.join(base, rel))))
    })
  }
  const canOffer = (src) => (src.match(/const canOffer = [\s\S]*?(?:\n\n|;\n)/) || [null])[0]
  const count = (src, s) => src.split(s).length - 1
  const hookBody = (src) => (src.match(/export function useCheckRequest\(\) \{[\s\S]*?\n\}\n/) || [null])[0]
  const mismatchCopy = (src) => (src.match(/export const SUBJECT_PIN_MISMATCH_TEXT =\n[^\n]*\n/) || [null])[0]
  test('base', 'useCheckRequest hook body and mismatch copy unchanged (ownership/cancellation controls)', () => {
    const rel = 'components/check/useCheckRequest.ts'
    if (!existsSync(path.join(base, rel))) return 'NOT_RUN absent from ../base'
    const b = read(base, rel), c = read(root, rel)
    assert.ok(hookBody(b), 'hook not found in base')
    assert.equal(hookBody(c), hookBody(b))
    if (mismatchCopy(b)) assert.equal(mismatchCopy(c), mismatchCopy(b))
  })
  test('base', 'homepage windowCheckoutAllowed gate unchanged', () => {
    if (!existsSync(path.join(base, homePath))) return 'NOT_RUN absent from ../base'
    const gate = (src) => (src.match(/windowCheckoutAllowed: [^\n]*\n/) || [null])[0]
    assert.ok(gate(read(base, homePath)), 'gate not found in base')
    assert.equal(gate(home), gate(read(base, homePath)))
  })
  const gates = (expr) => expr.replace(/^const canOffer = /, '').replace(/;?\s*$/, '').split('&&').map((t) => t.trim()).filter(Boolean)
  const previewGuard = { [fcrPath]: '!preview', [homePath]: '!result.preview' }
  for (const rel of [fcrPath, homePath]) {
    test('base', `canOffer keeps every base window/checkout gate, adds only the preview guard: ${rel}`, () => {
      if (!existsSync(path.join(base, rel))) return 'NOT_RUN absent from ../base'
      const b = read(base, rel), c = read(root, rel)
      assert.ok(canOffer(b), 'canOffer not found in base')
      assert.ok(canOffer(c), 'canOffer not found in candidate')
      const bt = gates(canOffer(b)), ct = gates(canOffer(c))
      for (const t of bt) assert.ok(ct.includes(t), 'missing gate: ' + t)
      assert.ok(ct.includes(previewGuard[rel]), 'preview guard missing')
      for (const t of ct) assert.ok(bt.includes(t) || t === previewGuard[rel], 'unexpected gate: ' + t)
      for (const s of ['/checkout?plan=diy', 'NEUTRAL_REPORT_PRICE}', 'NEUTRAL_REPORT_LIMITS}', '/api/followups/enroll', '/api/township-alert', '<KeepCheck ']) assert.equal(count(c, s), count(b, s), s)
    })
  }
}

// ── not executable offline ────────────────────────────────────────────────
notRun('component', 'React render of FreeCheckResult / HeroCheckResult', 'no React or DOM available; static checks above are source text only')
notRun('browser', 'homepage and /check journeys, screenshots', 'no browser available; nothing fabricated')
notRun('hook', 'useCheckRequest stale response cancellation (actual hook execution)', 'requires React runtime; parcel mismatch NOT covered')

let fail = 0
for (const [cat, status, name, detail] of results) {
  if (status === 'FAIL') fail++
  console.log(`${status.padEnd(7)} [${cat}] ${name}${detail ? ' — ' + detail : ''}`)
}
const tally = (s) => results.filter((r) => r[1] === s).length
console.log(`\nPASS ${tally('PASS')}  FAIL ${tally('FAIL')}  NOT_RUN ${tally('NOT_RUN')}`)
process.exitCode = fail ? 1 : 0
