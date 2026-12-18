/** @jest-environment node */
import {
  freeComparisonBrief,
  isFreeCheckSharedMetric,
  type FreeCheckSharedMetric,
} from "@/lib/free-check-comparison-contract"

function metric(subject = 2000, median = 1600): FreeCheckSharedMetric {
  return {
    version: "ot-shared-metric/v1",
    metric: "MEDIAN_ASSESSED_PER_BUILDING_SQFT",
    unit: "ASSESSED_USD_CENTS_PER_BUILDING_SQFT",
    cohortRule: "FREE_ELIGIBLE_POOL_MATCH_V1",
    stage: "mailed",
    taxYear: 2026,
    subjectExcluded: true,
    subjectAssessedCentsPerBuildingSqft: subject,
    subjectAssessedTotalCents: 3000000,
    comparableMedian: {
      unit: "ASSESSED_USD_CENTS_PER_BUILDING_SQFT",
      status: "COMPUTED",
      value: median,
      count: 3,
      minimumCount: 3,
    },
    sampleAdequacy: "NOT_QUALIFIED",
    claims: "ASSESSED_VALUES_ONLY_NO_MARKET_VALUE_NO_SAVINGS",
  }
}

const line = (percent: string, count = 3) =>
  `Difference from comparable median assessed value per building sq ft (${count} properties, you excluded): ${percent}`
const unavailable = "Difference from comparable median assessed value per building sq ft: unavailable."

describe("free comparison signed difference", () => {
  test.each([
    [2000, 1600, "+25.0%"],
    [1200, 1600, "-25.0%"],
    [1600, 1600, "0.0%"],
    [1600.1, 1600, "0.0%"],
    [1599.9, 1600, "0.0%"],
    [1.004, 1, "+0.4%"],
    [2029.520295202952, 1886.7686056372015, "+7.6%"],
    [Number.MAX_VALUE, Number.MAX_VALUE, "0.0%"],
    [Number.MIN_VALUE * 2, Number.MIN_VALUE, "+100.0%"],
  ])("uses unrounded source rates %s vs %s", (subject, median, expected) => {
    expect(freeComparisonBrief(metric(subject, median)).difference).toBe(line(expected))
  })

  it("reports the published comparable count without inferring eligibility", () => {
    const input = metric()
    input.comparableMedian.count = 17
    const result = freeComparisonBrief(input)
    expect(result.difference).toBe(line("+25.0%", 17))
    expect(result.difference).not.toMatch(/savings|tax bill|eligible|qualif|appeal|overassess|underassess/i)
  })

  it("preserves every existing brief field and leaves source values unchanged", () => {
    const input = metric()
    const before = JSON.stringify(input)
    const { difference, ...existing } = freeComparisonBrief(input)
    expect(difference).toBe(line("+25.0%"))
    expect(existing).toEqual({
      subjectTotal: "Your mailed assessed value, tax year 2026: $30,000",
      subject: "Your assessed value per building sq ft: $20.00",
      median: "Comparable median (3 properties, you excluded): $16.00",
      adequacy: "Sample adequacy: NOT QUALIFIED. Assessed values only, not market value or savings.",
      adequacyGloss: "“NOT QUALIFIED” describes this data sample: whether it is large enough to rely on has not been validated. It does not mean the property or its owner is ineligible for anything.",
    })
    expect(JSON.stringify(input)).toBe(before)
  })

  test.each([0, -1, NaN, Infinity, -Infinity])("keeps invalid rate %s behind existing guards", value => {
    for (const input of [metric(value, 1600), metric(2000, value)]) {
      expect(isFreeCheckSharedMetric(input)).toBe(false)
      expect(freeComparisonBrief(input).difference).toBe(unavailable)
    }
  })

  test.each([0, 2, -1, 3.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "does not display invalid/insufficient count %s", count => {
      const input = metric()
      input.comparableMedian.count = count
      expect(isFreeCheckSharedMetric(input)).toBe(false)
      expect(freeComparisonBrief(input).difference).toBe(unavailable)
    },
  )

  it("refuses an overflowing derived percentage even when source rates pass the guard", () => {
    const input = metric(Number.MAX_VALUE, Number.MIN_VALUE)
    expect(isFreeCheckSharedMetric(input)).toBe(true)
    expect(freeComparisonBrief(input).difference).toBe(unavailable)
  })

  it("preserves stage and claim guards", () => {
    for (const override of [{ stage: "final" }, { claims: "SAVINGS" }, { subjectExcluded: false }]) {
      const input = { ...metric(), ...override } as FreeCheckSharedMetric
      expect(isFreeCheckSharedMetric(input)).toBe(false)
      expect(freeComparisonBrief(input).difference).toBe(unavailable)
    }
  })
})
