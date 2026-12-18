/**
 * LOCAL-ONLY proposal planner. No provider, persistence, scheduler or send path.
 * Inputs must come from trusted authoritative retrieval/consent/suppression stores,
 * never directly from a request body. Source metadata is checked, not authenticated:
 * the upstream retrieval owns matching the digest to actual county response bytes.
 * The committed synthetic calendar is deliberately refused. No guessed date fallback.
 */
import {
  COUNTY_TIME_ZONE, SERVING_AGE_CEILING_MS, countyCalendarDay,
  evaluateOfficialDeadlineState,
  type DeadlineStage, type OfficialDeadlineSnapshot, type OfficialDeadlineState,
} from './deadlines/official-source-state'
import type { TownshipResolution } from './deadlines/township-resolution'

/** Proposed local policy, not an activated customer promise. Reconsent after 30 days. */
export const OPENING_CONSENT_VERSION = 'ot-township-opening-v1' as const
export const OPENING_CONSENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const OPENING_TRANSITION_MAX_AGE_MS = 24 * 60 * 60 * 1000

export type OpeningConsent = {
  recipientKey: string
  purpose: 'township-opening'
  version: string
  explicit: boolean
  dedicated: boolean
  channel: 'email'
  grantedAt: string
  /** Any revocation, even one after a later grant, requires reconciliation. */
  revokedAt: string | null
  townshipKey: string
  stage: DeadlineStage
  normalizedPin: string
}
export type OpeningObservation = {
  observedAt: string
  snapshot: OfficialDeadlineSnapshot | null
}
export type OpeningPlannerInput = {
  now: string
  stage: DeadlineStage
  township: TownshipResolution | null
  previous: OpeningObservation | null
  snapshot: OfficialDeadlineSnapshot | null
  /** Marketing consent is deliberately neither accepted nor consulted. */
  consent: OpeningConsent | null
  suppression: { checkedAt: string; state: 'clear' | 'suppressed' | 'unknown' } | null
  /** Include every held/reserved/attempted/sent/uncertain key; never just sent keys.
   * The caller must atomically reserve the returned key before retaining a candidate.
   * This pure function cannot provide cross-process exactly-once delivery. */
  history: { complete: boolean; keys: readonly string[] } | null
}
export type OpeningSuppressionReason =
  | 'clock_invalid' | 'identity_invalid' | 'consent_invalid'
  | 'suppression_not_clear' | 'history_unknown' | 'source_unverified'
  | 'not_open' | 'transition_unverified' | 'duplicate'
export type OpeningCandidate = {
  dedupeKey: string
  recipientKey: string
  townshipKey: string
  stage: DeadlineStage
  openDate: string
  lastFileDate: string
  officialSourceUrl: string
  contentSha256: string
  retrievedAt: string
  plannedAt: string
  /** Review expires at the earliest source/consent/suppression/serving boundary.
   * It is not permission to send, even before this instant. Replan after review. */
  reviewExpiresAt: string
  timeZone: typeof COUNTY_TIME_ZONE
  consentVersion: typeof OPENING_CONSENT_VERSION
  notice: string
}
export type OpeningPlan =
  | { status: 'suppressed'; reason: OpeningSuppressionReason; send: false }
  | { status: 'held_for_manual_approval'; send: false; candidate: OpeningCandidate }

const SOURCES: Record<DeadlineStage, { authority: string; urls: readonly string[] }> = {
  assessor: {
    authority: 'cook_county_assessor',
    urls: ['https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines'],
  },
  bor: {
    authority: 'cook_county_board_of_review',
    urls: ['https://www.cookcountyboardofreview.com/appeal-calendar',
      'https://www.cookcountyboardofreview.com/dates-and-deadlines'],
  },
}

/** Canonical UTC instants only: no host-timezone-dependent parsing or rollover. */
function instant(value: string): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return NaN
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return NaN
  return new Date(ms).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z') ? ms : NaN
}
function key(value: string): boolean {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
}
function verified(
  snapshot: OfficialDeadlineSnapshot | null, township: TownshipResolution,
  stage: DeadlineStage, at: string,
): Extract<OfficialDeadlineState, { kind: 'verified' }> | null {
  const authority = SOURCES[stage]
  if (!authority || !snapshot || snapshot.schemaVersion !== 1 || snapshot.synthetic !== false) return null
  const source = snapshot.sources?.[stage]
  if (!source || source.authority !== authority.authority ||
      !authority.urls.includes(source.sourceUrl) || !authority.urls.includes(source.finalUrl) ||
      typeof source.parserVersion !== 'string' || !source.parserVersion.trim() ||
      !Number.isFinite(instant(source.retrievedAt)) ||
      (source.sourceUpdatedAt !== null && !Number.isFinite(instant(source.sourceUpdatedAt)))) return null
  const state = evaluateOfficialDeadlineState({ snapshot, township, stage, evaluatedAt: at })
  return state.kind === 'verified' ? state : null
}

/**
 * Only an observed verified upcoming → verified open transition for the SAME
 * opening can yield a candidate. Unknown/closed → open is not evidence of this
 * transition. Only the Chicago opening day is admitted; there is no catch-up blast.
 * Always held, including after any external approval. No approval/send capability
 * is accepted or exported. This does not restore the retired township cron.
 */
export function planTownshipOpening(input: OpeningPlannerInput): OpeningPlan {
  const suppress = (reason: OpeningSuppressionReason): OpeningPlan => ({ status: 'suppressed', reason, send: false })
  const now = instant(input.now)
  if (!Number.isFinite(now)) return suppress('clock_invalid')
  const t = input.township
  if (!t || t.resolutionSource !== 'official_property_record' ||
      !/^\d{14}$/.test(t.normalizedPin) || !key(t.townshipKey) ||
      !Number.isFinite(instant(t.resolvedAt)) || instant(t.resolvedAt) > now ||
      (input.stage !== 'assessor' && input.stage !== 'bor')) return suppress('identity_invalid')

  const c = input.consent
  const granted = c ? instant(c.grantedAt) : NaN
  if (!c || c.purpose !== 'township-opening' || c.version !== OPENING_CONSENT_VERSION ||
      c.explicit !== true || c.dedicated !== true || c.channel !== 'email' || c.revokedAt !== null ||
      !key(c.recipientKey) || c.townshipKey !== t.townshipKey || c.stage !== input.stage ||
      c.normalizedPin !== t.normalizedPin || !Number.isFinite(granted) || granted > now ||
      now - granted >= OPENING_CONSENT_MAX_AGE_MS) return suppress('consent_invalid')

  const suppression = input.suppression
  const checked = suppression ? instant(suppression.checkedAt) : NaN
  if (!suppression || suppression.state !== 'clear' || !Number.isFinite(checked) || checked > now ||
      now - checked >= SERVING_AGE_CEILING_MS) return suppress('suppression_not_clear')
  if (!input.history || input.history.complete !== true || !Array.isArray(input.history.keys) ||
      !input.history.keys.every(k => typeof k === 'string')) return suppress('history_unknown')

  const current = verified(input.snapshot, t, input.stage, input.now)
  if (!current) return suppress('source_unverified')
  if (current.status !== 'open' || countyCalendarDay(now) !== current.openDate) return suppress('not_open')
  const observation = input.previous
  const observed = observation ? instant(observation.observedAt) : NaN
  if (!observation || !Number.isFinite(observed) || observed >= now || granted > observed ||
      now - observed > OPENING_TRANSITION_MAX_AGE_MS) return suppress('transition_unverified')
  const previous = verified(observation.snapshot, t, input.stage, observation.observedAt)
  if (!previous || previous.status !== 'upcoming' || previous.openDate !== current.openDate ||
      instant(previous.provenance.retrievedAt) > instant(current.provenance.retrievedAt)) return suppress('transition_unverified')

  // Stable per recipient/township/stage/opening; no revision/close-date/consent ID.
  // JSON tuple avoids delimiter collisions. New subscriptions cannot reset history.
  const dedupeKey = JSON.stringify(['ot-opening-v1', c.recipientKey, t.townshipKey, input.stage, current.openDate])
  if (input.history.keys.includes(dedupeKey)) return suppress('duplicate')
  return {
    status: 'held_for_manual_approval', send: false,
    candidate: {
      dedupeKey, recipientKey: c.recipientKey, townshipKey: t.townshipKey, stage: input.stage,
      openDate: current.openDate, lastFileDate: current.lastFileDate,
      officialSourceUrl: current.provenance.sourceUrl, contentSha256: current.provenance.contentSha256,
      retrievedAt: current.provenance.retrievedAt, plannedAt: input.now,
      reviewExpiresAt: new Date(Math.min(now + SERVING_AGE_CEILING_MS,
        checked + SERVING_AGE_CEILING_MS, granted + OPENING_CONSENT_MAX_AGE_MS,
        // Reverification at Chicago midnight is mandatory, even within 15 minutes.
        ...Array.from({ length: 17 }, (_, n) => Math.floor(now / 60_000) * 60_000 + n * 60_000)
          .filter(ms => countyCalendarDay(ms) !== current.openDate),
      )).toISOString(),
      timeZone: COUNTY_TIME_ZONE, consentVersion: OPENING_CONSENT_VERSION,
      notice: 'The official township calendar lists an opening. This does not establish filing eligibility. Confirm the current dates with the county before filing.',
    },
  }
}
