/** @jest-environment node */
import { buildOtConversionSummary, OT_CONVERSION_STAGES } from '../../lib/analytics/ot-conversion-summary'

const start = '2026-11-19', end = '2026-12-16'
const observation = (count: number | null, extra = {}) => ({
  count, startDate: start, endDate: end, coverage: 'complete',
  deduplicated: true, samplesExcluded: true, internalExcluded: true, exactAggregate: true, ...extra,
})
const input = <T extends object>(stages: T = {} as T) => ({ startDate: start, endDate: end, stages })
const complete = () => input({
  visitors: observation(100), starts: observation(60), completed: observation(40),
  newConfirmedOptIns: observation(10, { firstConfirmationOnly: true, crossChannelDeduplicated: true }),
  qualifiedOffers: observation(30, { allowCheckoutOnly: true }),
  verifiedPurchases: observation(3, { signedSettlementOnly: true, tier: 'T2', currency: 'USD', amountCents: 6900 }),
})
function report(value: unknown) {
  const result = buildOtConversionSummary(value)
  if (!result.ok) throw new Error('Expected accepted input')
  return result.report
}

describe('offline OT $69 aggregate summary', () => {
  it('keeps every absent stage unknown, never zero', () => {
    const r = report(input())
    expect(Object.keys(r.stages)).toEqual([...OT_CONVERSION_STAGES])
    for (const stage of Object.values(r.stages)) {
      expect(stage.count).toBeNull()
      expect(stage.status).toBe('missing')
      expect(stage.missingCount).toBeNull()
    }
    expect(r.ratios.every(ratio => ratio.value === null)).toBe(true)
  })
  it('reports units and descriptive period ratios without inventing attribution', () => {
    const r = report(complete())
    expect(r.ratios.map(x => x.value)).toEqual([0.6, 40 / 60, 0.25, 0.1])
    expect(r.ratios[0]).toMatchObject({ denominator: 100, numerator: 60, kind: 'aggregate_period_ratio_not_cohort_conversion' })
    expect(r.stages.visitors.unit).toBe('distinct_observed_visitors')
    expect(r.stages.completed.unit).toBe('distinct_check_attempts')
    expect(r.stages.newConfirmedOptIns.unit).toBe('distinct_new_confirmed_people')
    expect(r.stages.verifiedPurchases.source).toBe('signed_stripe_settled_order_ledger')
    expect(r.attribution).toBe('not_established')
    expect(r.revenue).toBeNull()
  })
  it.each(['deduplicated', 'samplesExcluded', 'internalExcluded', 'exactAggregate'])('fails closed on unknown/false %s', key => {
    for (const value of [false, null, undefined]) {
      const r = report(input({ completed: observation(14, { [key]: value }) }))
      expect(r.stages.completed.count).toBeNull()
      expect(r.stages.completed.status).toBe('unverified_population')
    }
  })
  it.each(['partial', 'unknown', 'unavailable'])('does not upgrade %s capture to a total', coverage => {
    const r = report(input({ completed: observation(14, { coverage }) }))
    expect(r.stages.completed.count).toBeNull()
    expect(r.stages.completed.observedCount).toBe(14)
    expect(r.stages.completed.coverage).toBe(coverage)
    expect(r.stages.completed.missingCount).toBeNull()
  })
  it('requires exactly aligned capture periods', () => {
    const r = report(input({ starts: observation(60, { startDate: '2026-11-20' }) }))
    expect(r.stages.starts.status).toBe('coverage_mismatch')
    expect(r.stages.starts.count).toBeNull()
  })
  it('retains explicit null instead of treating complete capture as zero', () => {
    expect(report(input({ visitors: observation(null) })).stages.visitors.status).toBe('unknown_count')
  })
  it('requires first-time confirmation and cross-channel dedup; never sums subscriptions', () => {
    for (const flags of [{}, { firstConfirmationOnly: true }, { crossChannelDeduplicated: true }]) {
      expect(report(input({ newConfirmedOptIns: observation(8, flags) })).stages.newConfirmedOptIns.count).toBeNull()
    }
  })
  it('does not equate supportive/qualified with an available $69 offer', () => {
    expect(report(input({ qualifiedOffers: observation(30) })).stages.qualifiedOffers.count).toBeNull()
  })
  it.each([
    {}, { signedSettlementOnly: false, tier: 'T2', currency: 'USD', amountCents: 6900 },
    { signedSettlementOnly: true, tier: 'T3', currency: 'USD', amountCents: 6900 },
    { signedSettlementOnly: true, tier: 'T2', currency: 'EUR', amountCents: 6900 },
    { signedSettlementOnly: true, tier: 'T2', currency: 'USD', amountCents: 0 },
  ])('refuses non-authoritative or wrong-product purchases: %j', flags => {
    expect(report(input({ verifiedPurchases: observation(3, flags) })).stages.verifiedPurchases.count).toBeNull()
  })
  it('keeps zero denominators, small samples, and nonnested stages explicit', () => {
    const zero = report(input({ qualifiedOffers: observation(0, { allowCheckoutOnly: true }) }))
    expect(zero.ratios[3].value).toBeNull()
    const small = complete(); small.stages.completed.count = 14
    expect(report(small).ratios[2]).toMatchObject({ value: null, status: 'small_denominator' })
    const larger = complete(); larger.stages.starts.count = 101
    expect(report(larger).ratios[0]).toMatchObject({ value: null, status: 'numerator_exceeds_denominator' })
    const empty = complete(); empty.stages.qualifiedOffers.count = 0; empty.stages.verifiedPurchases.count = 0
    expect(report(empty).ratios[3]).toMatchObject({ value: null, status: 'zero_denominator' })
  })
  it('documents supplied historical counts without falsely certifying their population', () => {
    // Owner-provided Nov19–Dec16 context, NOT a fresh data read: 14 completions,
    // 0 qualified, 0 new followup OR township signups, 0 payments; visitors/starts unknown.
    // Historical internal-test classification and capture completeness are not established.
    const r = report(input({ completed: observation(14, { coverage: 'unknown', internalExcluded: null }) }))
    expect(r.stages.completed.count).toBeNull()
    expect(r.stages.visitors.count).toBeNull()
    expect(r.ratios.every(x => x.value === null)).toBe(true)
  })
  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '14'])('rejects invalid count %s without reflecting it', count => {
    expect(buildOtConversionSummary(input({ completed: observation(count as number) }))).toEqual({ ok: false, violations: ['INVALID_INPUT'] })
  })
  it.each([
    { email: 'private@example.invalid' },
    { stages: { completed: { ...observation(1), pin: 'private-parcel' } } },
    { startDate: '2026-02-30' }, { endDate: '2026-11-18' },
    { stages: { purchase: observation(3) } }, { stages: null },
  ])('rejects extra fields/invalid bounds with value-free errors', extra => {
    const result = buildOtConversionSummary({ ...input(), ...extra })
    expect(result).toEqual({ ok: false, violations: ['INVALID_INPUT'] })
    expect(JSON.stringify(result)).not.toContain('private')
  })
  it('does not mutate input or emit hidden metadata', () => {
    const source = complete(), before = JSON.stringify(source)
    const r = report(source)
    expect(JSON.stringify(source)).toBe(before)
    expect(JSON.stringify(r)).not.toContain('transaction_id')
    expect(JSON.stringify(r)).not.toContain('campaign')
  })
})
