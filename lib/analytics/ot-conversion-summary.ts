/**
 * Offline, aggregate-only $69 funnel. No I/O, credentials, identifiers or raw events.
 *
 * Adapter contract (NOT a replacement for verification at the source):
 * - page_view: DISTINCT observed visitors, not page views, sessions or all traffic;
 * - free_check_started/completed: DISTINCT check attempts, not event deliveries;
 * - free_check_qualified: DISTINCT attempts with allow_checkout=true. Supportive
 *   alone is insufficient: existing instrumentation also qualifies closed windows;
 * - new opt-ins: first confirmed consenting people, union-deduplicated across
 *   followup and township channels; repeats, existing subscriptions and pending
 *   requests are excluded. A successful form POST is not confirmation evidence;
 * - purchases: DISTINCT settled T2 orders from verified signed Stripe processing,
 *   USD 6900 only, excluding test mode/internal/sample orders and webhook replays.
 *   GA purchase events, checkout returns and initiated sessions are not authority.
 *
 * Producers must attest those semantics plus population exclusions/coverage BEFORE
 * supplying aggregates. exactAggregate=true asserts unsampled, unthresholded,
 * uncollapsed, non-estimated counts; samplesExcluded refers to demo/test fixtures.
 * This pure evaluator cannot verify signatures or deduplicate
 * hidden identities itself. No existing live adapter or lead logger is wired here.
 * Complete means complete capture of the declared measured population in the same
 * inclusive UTC calendar interval; it does not prove total site traffic capture.
 * Unknown exclusion provenance is fail-closed, including historical staff traffic.
 * Never sum daily unique visitors or per-channel opt-ins to obtain period uniques.
 *
 * Ratios are period count ratios with explicit units, NOT linked paths/cohorts,
 * causal conversion rates, campaign attribution, or revenue. No joining on dates,
 * contact data, parcels, UTMs or browser identifiers. Purchase dollars are not
 * inferred by multiplying count by list price (refunds/discounts are not modeled).
 */
export const OT_CONVERSION_STAGES = [
  'visitors', 'starts', 'completed', 'newConfirmedOptIns', 'qualifiedOffers', 'verifiedPurchases',
] as const
export type OtConversionStage = (typeof OT_CONVERSION_STAGES)[number]
type Coverage = 'complete' | 'partial' | 'unknown' | 'unavailable'
type Json = Record<string, unknown>

const DEFINITIONS = {
  visitors: { source: 'page_view', unit: 'distinct_observed_visitors' },
  starts: { source: 'free_check_started', unit: 'distinct_check_attempts' },
  completed: { source: 'free_check_completed', unit: 'distinct_check_attempts' },
  newConfirmedOptIns: { source: 'confirmed_opt_in_ledger', unit: 'distinct_new_confirmed_people' },
  qualifiedOffers: { source: 'free_check_qualified_allow_checkout', unit: 'distinct_check_attempts' },
  verifiedPurchases: { source: 'signed_stripe_settled_order_ledger', unit: 'distinct_settled_orders' },
} as const
const COMMON = ['count', 'startDate', 'endDate', 'coverage', 'deduplicated', 'samplesExcluded', 'internalExcluded', 'exactAggregate']
const EXTRA: Record<OtConversionStage, string[]> = {
  visitors: [], starts: [], completed: [],
  newConfirmedOptIns: ['firstConfirmationOnly', 'crossChannelDeduplicated'],
  qualifiedOffers: ['allowCheckoutOnly'],
  verifiedPurchases: ['signedSettlementOnly', 'tier', 'currency', 'amountCents'],
}
const LINKS: readonly (readonly [OtConversionStage, OtConversionStage])[] = [
  ['visitors', 'starts'], ['starts', 'completed'], ['completed', 'newConfirmedOptIns'],
  ['qualifiedOffers', 'verifiedPurchases'],
]

export type OtStageSummary = {
  source: string
  unit: string
  count: number | null
  observedCount: number | null
  coverage: Coverage
  missingCount: null
  status: 'missing' | 'unknown_count' | 'unverified_population' | 'unverified_semantics' |
    'coverage_mismatch' | 'incomplete_capture' | 'available'
}
export type OtPeriodRatio = {
  from: OtConversionStage
  to: OtConversionStage
  denominator: number | null
  numerator: number | null
  denominatorUnit: string
  numeratorUnit: string
  kind: 'aggregate_period_ratio_not_cohort_conversion'
  value: number | null
  status: 'unknown_counts' | 'zero_denominator' | 'numerator_exceeds_denominator' | 'small_denominator' | 'available'
}
export type OtConversionSummary = {
  schema: 'ot.offline_conversion_summary.v1'
  startDate: string
  endDate: string
  population: 'source_attested_observed_population_not_total_traffic'
  authority: 'caller_supplied_aggregates_not_independently_verified'
  attribution: 'not_established'
  revenue: null
  stages: Record<OtConversionStage, OtStageSummary>
  ratios: OtPeriodRatio[]
}

function object(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}
function keys(value: Json, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key))
}
function date(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}
function validObservation(value: unknown, stage: OtConversionStage): value is Json {
  if (!object(value) || !keys(value, [...COMMON, ...EXTRA[stage]])) return false
  if (value.count !== null && !(typeof value.count === 'number' && Number.isSafeInteger(value.count) && value.count >= 0)) return false
  if (!date(value.startDate) || !date(value.endDate) || value.startDate > value.endDate) return false
  if (!['complete', 'partial', 'unknown', 'unavailable'].includes(value.coverage as string)) return false
  // Missing attestations are unknown, not evidence of exclusion or completeness.
  for (const key of ['deduplicated', 'samplesExcluded', 'internalExcluded', 'exactAggregate', 'firstConfirmationOnly',
    'crossChannelDeduplicated', 'allowCheckoutOnly', 'signedSettlementOnly']) {
    if (value[key] !== undefined && value[key] !== null && typeof value[key] !== 'boolean') return false
  }
  return true
}
function summarize(stage: OtConversionStage, row: Json | undefined, start: string, end: string): OtStageSummary {
  const result: OtStageSummary = {
    ...DEFINITIONS[stage], count: null, observedCount: null, coverage: 'unknown', missingCount: null, status: 'missing',
  }
  if (!row) return result
  result.coverage = row.coverage as Coverage
  if (row.deduplicated !== true || row.samplesExcluded !== true || row.internalExcluded !== true || row.exactAggregate !== true) {
    result.status = 'unverified_population'; return result
  }
  const semantic = stage === 'newConfirmedOptIns'
    ? row.firstConfirmationOnly === true && row.crossChannelDeduplicated === true
    : stage === 'qualifiedOffers' ? row.allowCheckoutOnly === true
    : stage === 'verifiedPurchases' ? row.signedSettlementOnly === true && row.tier === 'T2' &&
      row.currency === 'USD' && row.amountCents === 6900 : true
  if (!semantic) { result.status = 'unverified_semantics'; return result }
  if (row.startDate !== start || row.endDate !== end) { result.status = 'coverage_mismatch'; return result }
  result.observedCount = row.count as number | null
  if (row.count === null) { result.status = 'unknown_count'; return result }
  if (row.coverage !== 'complete') { result.status = 'incomplete_capture'; return result }
  result.count = row.count as number
  result.status = 'available'
  return result
}
function ratio(from: OtConversionStage, to: OtConversionStage, stages: OtConversionSummary['stages']): OtPeriodRatio {
  const denominator = stages[from].count, numerator = stages[to].count
  const status = numerator === null || denominator === null ? 'unknown_counts'
    : denominator === 0 ? 'zero_denominator'
    : numerator > denominator ? 'numerator_exceeds_denominator'
    // Same minimum denominator convention as the existing funnel-dropoff report.
    : denominator < 30 ? 'small_denominator' : 'available'
  return {
    from, to, denominator, numerator, denominatorUnit: stages[from].unit, numeratorUnit: stages[to].unit,
    kind: 'aggregate_period_ratio_not_cohort_conversion', status,
    value: status === 'available' ? numerator! / denominator! : null,
  }
}

/** Closed input; errors never include supplied keys, values or exception text. */
export function buildOtConversionSummary(input: unknown):
  { ok: true; report: OtConversionSummary } | { ok: false; violations: ['INVALID_INPUT'] } {
  const invalid = { ok: false as const, violations: ['INVALID_INPUT'] as ['INVALID_INPUT'] }
  if (!object(input) || !keys(input, ['startDate', 'endDate', 'stages']) ||
    !date(input.startDate) || !date(input.endDate) || input.startDate > input.endDate ||
    !object(input.stages) || !keys(input.stages, OT_CONVERSION_STAGES)) return invalid
  if ((Date.parse(input.endDate) - Date.parse(input.startDate)) / 86400000 >= 366) return invalid
  const stages = {} as OtConversionSummary['stages']
  for (const stage of OT_CONVERSION_STAGES) {
    const row = input.stages[stage]
    if (row !== undefined && !validObservation(row, stage)) return invalid
    stages[stage] = summarize(stage, row as Json | undefined, input.startDate, input.endDate)
  }
  return { ok: true, report: {
    schema: 'ot.offline_conversion_summary.v1', startDate: input.startDate, endDate: input.endDate,
    population: 'source_attested_observed_population_not_total_traffic',
    authority: 'caller_supplied_aggregates_not_independently_verified', attribution: 'not_established', revenue: null,
    stages, ratios: LINKS.map(([from, to]) => ratio(from, to, stages)),
  } }
}
