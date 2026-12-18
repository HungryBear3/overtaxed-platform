import { CC_02 } from '@/lib/copy/canonical'
import { canonicalFreeCheckOutcome } from '@/lib/free-check-outcome-contract'

/** Synthetic only. Shared verbatim by repair.test.tsx and browser.tsx. */
export const REAL_SOURCE = 'Cook County Open Data'
export const SUBJECT_PIN = '16-01-216-001-0000'
export const OTHER_PIN = '17-02-300-001-0000'
export const SUBJECT = {
  pin: SUBJECT_PIN, address: '100 Test St', city: 'Chicago', zipCode: '60601', township: 'Lake View',
  neighborhoodCode: '71', taxYear: 2025, assessedTotalValue: 38700, marketValue: null,
}
export const METRIC = {
  version: 'ot-shared-metric/v1',
  metric: 'MEDIAN_ASSESSED_PER_BUILDING_SQFT',
  unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT',
  cohortRule: 'FREE_ELIGIBLE_POOL_MATCH_V1',
  stage: 'mailed',
  taxYear: 2025,
  subjectExcluded: true,
  subjectAssessedCentsPerBuildingSqft: 2150,
  subjectAssessedTotalCents: 3870000,
  comparableMedian: { unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT', status: 'COMPUTED', value: 1900, count: 7, minimumCount: 3 },
  sampleAdequacy: 'NOT_QUALIFIED',
  claims: 'ASSESSED_VALUES_ONLY_NO_MARKET_VALUE_NO_SAVINGS',
}
export const OPEN_WINDOW = {
  township: 'Lake View', status: 'open', openDate: '2026-12-01', closeDate: '2027-02-15',
  filingUrl: 'https://example.invalid/file', note: null, pendingReason: null, allowCheckout: true,
  showDates: true, showCountdown: true, allowDeadlineCta: true, allowReminderSignup: true,
}
const COMPS = [
  { pin: '16-01-216-002-0000', address: '102 Test St', city: 'Chicago', assessedValue: 36000, marketValue: null, squareFeet: 1800, yearBuilt: 1920, propertyClass: '2-03' },
]
export const outcomeFor = (code: any, reason: any) => ({ ...canonicalFreeCheckOutcome(code, reason) })
const metric = () => ({ ...METRIC, comparableMedian: { ...METRIC.comparableMedian } })

export function baseResult(over: Record<string, unknown> = {}): any {
  return {
    subject: { ...SUBJECT },
    compCount: 7,
    comps: COMPS.map((c) => ({ ...c })),
    sharedMetric: null,
    insufficientComparisonMinimum: 3,
    avgComparableAssessedValue: null,
    equityRatio: null,
    targetEquityRatio: 10,
    avgCompEquityRatio: null,
    assessmentGap: null,
    potentialOverpaymentPerYear: null,
    potentialOverpayment3Year: null,
    appealArgumentText: null,
    appealWindowStatus: null,
    propertyCharacteristics: null,
    source: REAL_SOURCE,
    disclosure: CC_02,
    sourceCaveat: null,
    outcome: outcomeFor('insufficient_evidence', 'no_comparables'),
    ...over,
  }
}
export const shortfallResult = (over: Record<string, unknown> = {}) => baseResult(over)
export const numericResult = (over: Record<string, unknown> = {}) =>
  baseResult({ outcome: outcomeFor('insufficient_evidence', 'eligibility_policy_unsigned'), sharedMetric: metric(), ...over })
export const supportiveResult = (window: unknown) =>
  baseResult({ outcome: outcomeFor('supportive', null), sharedMetric: metric(), appealWindowStatus: window })
export const withSubject = (result: any, patch: Record<string, unknown>) => ({ ...result, subject: { ...result.subject, ...patch } })

export const FIXTURES: Record<'numeric' | 'shortfall' | 'untrusted' | 'preview', any> = {
  numeric: numericResult(),
  shortfall: shortfallResult(),
  untrusted: shortfallResult({ outcome: { ...outcomeFor('insufficient_evidence', 'no_comparables'), allowCheckout: true } }),
  preview: numericResult({ preview: true }),
}
