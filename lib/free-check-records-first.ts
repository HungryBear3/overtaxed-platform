/**
 * Records-first free-check card: one pure decision over a route payload, shared
 * by /check and the homepage so both surfaces word and order it identically.
 *
 * Returns a view ONLY for a trusted, real (non-preview) insufficient_evidence
 * result that either carries a validated comparison ("numeric") or proves the
 * comparable shortfall ("shortfall"). Everything else returns null, and the
 * caller keeps its existing rendering unchanged. A shortfall is never inferred
 * from an invalid metric.
 */
import { CC_02, CC_05 } from "@/lib/copy/canonical"
import {
  describeComparisonEvidence,
  freeComparisonBrief,
  isFreeCheckSharedMetric,
} from "@/lib/free-check-comparison-contract"
import { isCanonicalFreeCheckOutcome } from "@/lib/free-check-outcome-contract"

export const RECORDS_FIRST_REAL_SOURCE = "Cook County Open Data"

export const RECORDS_FIRST_LABELS = Object.freeze({
  records: "What county records show",
  limits: "What these records cannot tell us",
  conclusion: "What this check concludes",
})

export const RECORDS_FIRST_DIFFERENCE_LIMIT =
  "The difference from the comparable median does not establish overassessment or tax savings."

export const RECORDS_FIRST_SHORTFALL_TEXT =
  "Fewer than 3 properties met the comparison rules, so this check shows no median and draws no conclusion about your property."

const SHORTFALL_REASONS: ReadonlySet<string> = new Set(["no_comparables", "below_min_comparable_count"])

export type RecordsFirstInput = {
  outcome: unknown
  /** The raw wire disclosure. Must equal CC_02 exactly; absent means an older build. */
  disclosure: unknown
  sharedMetric: unknown
  comparisonEvidence?: unknown
  insufficientComparisonMinimum: unknown
  noAssessedValue: unknown
  source: unknown
  preview: boolean
}

export type RecordsFirstView = {
  kind: "numeric" | "shortfall"
  records: readonly string[]
  limits: readonly string[]
  conclusion: string
  provenance: string | null
}

export function recordsFirstView(input: RecordsFirstInput): RecordsFirstView | null {
  if (!input || input.preview !== false) return null
  if (input.source !== RECORDS_FIRST_REAL_SOURCE) return null
  if (input.disclosure !== CC_02) return null
  if (input.noAssessedValue) return null
  const outcome = input.outcome
  if (!isCanonicalFreeCheckOutcome(outcome)) return null
  if (outcome.code !== "insufficient_evidence" || outcome.headline !== CC_05) return null

  if (outcome.showRecordComparison && isFreeCheckSharedMetric(input.sharedMetric)) {
    const brief = freeComparisonBrief(input.sharedMetric)
    const view: RecordsFirstView = {
      kind: "numeric",
      records: Object.freeze([brief.subject, brief.median, brief.difference, brief.subjectTotal]),
      limits: Object.freeze([brief.adequacy, brief.adequacyGloss, RECORDS_FIRST_DIFFERENCE_LIMIT]),
      conclusion: CC_05,
      provenance: describeComparisonEvidence(input.comparisonEvidence),
    }
    return Object.freeze(view)
  }

  if (provenComparableShortfall(input)) {
    const view: RecordsFirstView = {
      kind: "shortfall",
      records: Object.freeze([]),
      limits: Object.freeze([RECORDS_FIRST_SHORTFALL_TEXT]),
      conclusion: CC_05,
      provenance: null,
    }
    return Object.freeze(view)
  }

  return null
}

/**
 * The single proven comparable-shortfall boolean. The records-first shortfall
 * card, the /check and homepage fallback line, and the KeepCheck device save all
 * consume this, never the raw `insufficientComparisonMinimum`. True only for a
 * canonical insufficient_evidence outcome whose reason is no_comparables or
 * below_min_comparable_count, a null sharedMetric, a minimum of exactly 3, no
 * missing subject assessment, the exact CC-02 disclosure, and a real,
 * non-preview source. An untrusted outcome, disclosure drift (including an
 * absent disclosure from a legacy build), an invalid metric, any other or
 * unknown reason, and every preview resolve to false.
 */
export function provenComparableShortfall(input: RecordsFirstInput): boolean {
  if (!input || input.preview !== false) return false
  if (input.source !== RECORDS_FIRST_REAL_SOURCE) return false
  if (input.disclosure !== CC_02) return false
  if (input.noAssessedValue) return false
  const outcome = input.outcome
  if (!isCanonicalFreeCheckOutcome(outcome)) return false
  if (outcome.code !== "insufficient_evidence" || outcome.headline !== CC_05) return false
  if (outcome.reason === null || !SHORTFALL_REASONS.has(outcome.reason)) return false
  return input.sharedMetric === null && input.insufficientComparisonMinimum === 3
}
