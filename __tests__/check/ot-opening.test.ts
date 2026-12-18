/** @jest-environment node */
import { planTownshipOpening, OPENING_CONSENT_VERSION, type OpeningPlannerInput } from '../../lib/ot-opening'
import type { OfficialDeadlineSnapshot } from '../../lib/deadlines/official-source-state'
import committed from '../../data/deadlines/cook-county.json'

// Fictional source-shaped fixtures, NOT county retrievals or current dates.
const url = 'https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines'
function snapshot(retrievedAt: string, openDate = '2026-12-17'): OfficialDeadlineSnapshot {
  return { schemaVersion: 1, synthetic: false, sources: { assessor: {
    authority: 'cook_county_assessor', sourceUrl: url, finalUrl: url,
    retrievedAt, sourceUpdatedAt: null, contentSha256: 'a'.repeat(64),
    httpStatus: 200, parseStatus: 'ok', parserVersion: '1.0.0',
  } }, townships: { berwyn: { townshipName: 'Berwyn', stages: { assessor: {
    noticeDate: null, openDate, lastFileDate: '2026-12-30',
  } } } } }
}
function input(): OpeningPlannerInput {
  return {
    now: '2026-12-17T15:00:00.000Z', stage: 'assessor',
    township: { inputKind: 'pin', normalizedPin: '12345678901234', normalizedAddress: null,
      townshipKey: 'berwyn', townshipName: 'Berwyn', resolutionSource: 'official_property_record',
      resolvedAt: '2026-12-16T17:00:00.000Z' },
    previous: { observedAt: '2026-12-16T18:00:00.000Z', snapshot: snapshot('2026-12-16T17:59:00.000Z') },
    snapshot: snapshot('2026-12-17T14:59:00.000Z'),
    consent: { recipientKey: 'recipient-1', purpose: 'township-opening', version: OPENING_CONSENT_VERSION,
      explicit: true, dedicated: true, channel: 'email', grantedAt: '2026-12-16T17:30:00.000Z',
      revokedAt: null, townshipKey: 'berwyn', stage: 'assessor', normalizedPin: '12345678901234' },
    suppression: { checkedAt: '2026-12-17T15:00:00.000Z', state: 'clear' },
    history: { complete: true, keys: [] },
  }
}
function reason(i: OpeningPlannerInput, expected: string) {
  expect(planTownshipOpening(i)).toEqual({ status: 'suppressed', reason: expected, send: false })
}

describe('local township opening planner (no dispatch)', () => {
  it('holds a verified upcoming-to-open transition for manual approval only', () => {
    const i = input(); const before = JSON.stringify(i)
    const p = planTownshipOpening(i)
    expect(p.status).toBe('held_for_manual_approval')
    expect(p.send).toBe(false)
    if (p.status !== 'held_for_manual_approval') throw Error('expected held plan')
    expect(p.candidate).toMatchObject({ townshipKey: 'berwyn', stage: 'assessor', openDate: '2026-12-17',
      officialSourceUrl: url, timeZone: 'America/Chicago', recipientKey: 'recipient-1' })
    expect(p.candidate.notice).toContain('does not establish filing eligibility')
    expect(p.candidate).not.toHaveProperty('email')
    expect(JSON.stringify(i)).toBe(before)
    expect(planTownshipOpening(i)).toEqual(p)
  })
  it('refuses the actual committed synthetic authoritative snapshot', () => {
    const i = input(); i.snapshot = committed as OfficialDeadlineSnapshot
    reason(i, 'source_unverified')
  })
  it.each(['missing', 'stale', 'future', 'parse', 'hash', 'http', 'authority', 'url', 'redirect', 'schema', 'synthetic', 'township', 'stage', 'date'])(
    'refuses %s current source', (kind) => {
      const i = input(); const s = i.snapshot!; const p = s.sources.assessor!
      if (kind === 'missing') i.snapshot = null
      if (kind === 'stale') p.retrievedAt = '2026-12-16T23:59:00Z'
      if (kind === 'future') p.retrievedAt = '2026-12-17T15:00:01Z'
      if (kind === 'parse') p.parseStatus = 'parse_error'
      if (kind === 'hash') p.contentSha256 = 'unknown'
      if (kind === 'http') p.httpStatus = 403
      if (kind === 'authority') p.authority = 'cook_county_board_of_review'
      if (kind === 'url') p.sourceUrl = 'https://www.cookcountyassessoril.gov.evil.test/calendar'
      if (kind === 'redirect') p.finalUrl = 'https://example.test/calendar'
      if (kind === 'schema') s.schemaVersion = 2
      if (kind === 'synthetic') s.synthetic = true
      if (kind === 'township') s.townships = {}
      if (kind === 'stage') s.townships.berwyn.stages = {}
      if (kind === 'date') s.townships.berwyn.stages.assessor!.openDate = '2026-02-31'
      reason(i, 'source_unverified')
    })
  it.each(['missing', 'stale', 'already-open', 'changed-opening', 'future-observation'])(
    'refuses %s prior transition evidence', (kind) => {
      const i = input()
      if (kind === 'missing') i.previous = null
      if (kind === 'stale') i.previous!.snapshot!.sources.assessor!.retrievedAt = '2026-12-14T17:00:00Z'
      if (kind === 'already-open') i.previous!.snapshot!.townships.berwyn.stages.assessor!.openDate = '2026-12-16'
      if (kind === 'changed-opening') i.previous!.snapshot!.townships.berwyn.stages.assessor!.openDate = '2026-12-18'
      if (kind === 'future-observation') i.previous!.observedAt = '2026-12-18T18:00:00Z'
      reason(i, 'transition_unverified')
    })
  it.each(['missing', 'marketing', 'implicit', 'bundled', 'version', 'stale', 'future', 'revoked', 'township', 'stage', 'pin', 'channel'])(
    'refuses %s consent', (kind) => {
      const i = input(); const c = i.consent!
      if (kind === 'missing') i.consent = null
      if (kind === 'marketing') Object.assign(c, { purpose: 'marketing' })
      if (kind === 'implicit') c.explicit = false
      if (kind === 'bundled') c.dedicated = false
      if (kind === 'version') c.version = 'old-version'
      if (kind === 'stale') c.grantedAt = '2026-10-01T00:00:00Z'
      if (kind === 'future') c.grantedAt = '2026-12-18T00:00:00Z'
      if (kind === 'revoked') c.revokedAt = '2026-12-16T17:45:00Z'
      if (kind === 'township') c.townshipKey = 'bloom'
      if (kind === 'stage') c.stage = 'bor'
      if (kind === 'pin') c.normalizedPin = '00000000000000'
      if (kind === 'channel') Object.assign(c, { channel: 'sms' })
      reason(i, 'consent_invalid')
    })
  it.each(['missing', 'unknown', 'suppressed', 'stale', 'future'])(
    'refuses %s suppression evidence', (kind) => {
      const i = input()
      if (kind === 'missing') i.suppression = null
      if (kind === 'unknown') i.suppression!.state = 'unknown'
      if (kind === 'suppressed') i.suppression!.state = 'suppressed'
      if (kind === 'stale') i.suppression!.checkedAt = '2026-12-17T14:44:59Z'
      if (kind === 'future') i.suppression!.checkedAt = '2026-12-17T15:00:01Z'
      reason(i, 'suppression_not_clear')
    })
  it('requires complete history, including prior held, claimed, sent and uncertain attempts', () => {
    const i = input(); i.history = null; reason(i, 'history_unknown')
    i.history = { complete: false, keys: [] }; reason(i, 'history_unknown')
    i.history.complete = true
    const p = planTownshipOpening(i)
    if (p.status !== 'held_for_manual_approval') throw Error('expected held')
    i.history.keys = [p.candidate.dedupeKey]; reason(i, 'duplicate')
    // Closing-date and retrieval revisions must not mint a new event.
    i.snapshot!.townships.berwyn.stages.assessor!.lastFileDate = '2026-12-31'
    i.snapshot!.sources.assessor!.contentSha256 = 'b'.repeat(64)
    reason(i, 'duplicate')
  })
  it('does not accept marketing/page-slug identity or unknown township', () => {
    const i = input(); i.township = null; reason(i, 'identity_invalid')
    Object.assign(i, { township: { townshipKey: 'berwyn', townshipName: 'Berwyn', resolutionSource: 'page_slug' } })
    reason(i, 'identity_invalid')
  })
  it('requires an explicit timezone and refuses invalid clocks', () => {
    const i = input(); i.now = '2026-12-17T09:00:00'; reason(i, 'clock_invalid')
    i.now = 'not-a-date'; reason(i, 'clock_invalid')
  })
  it.each([
    ['2026-12-17', '2026-12-17T05:59:59Z', 'not_open'],
    ['2026-12-17', '2026-12-17T06:00:00Z', 'held_for_manual_approval'],
    ['2026-07-17', '2026-07-17T04:59:59Z', 'not_open'],
    ['2026-07-17', '2026-07-17T05:00:00Z', 'held_for_manual_approval'],
  ])('uses Chicago midnight (DST aware): %s at %s', (day, now, expected) => {
    const i = input(); i.now = now
    const prior = day.replace(/17$/, '16')
    i.previous!.observedAt = `${prior}T18:00:00Z`
    i.previous!.snapshot = snapshot(`${prior}T17:59:00Z`, day)
    i.snapshot = snapshot(now, day)
    i.consent!.grantedAt = `${prior}T17:30:00Z`
    i.township!.resolvedAt = `${prior}T17:00:00Z`
    i.suppression!.checkedAt = now
    const result = planTownshipOpening(i)
    expect(result.status === 'suppressed' ? result.reason : result.status).toBe(expected)
  })
  it('holds Board of Review separately using its own authoritative source', () => {
    const i = input(); i.stage = 'bor'; i.consent!.stage = 'bor'
    for (const s of [i.snapshot!, i.previous!.snapshot!]) {
      s.sources.bor = { ...s.sources.assessor!, authority: 'cook_county_board_of_review',
        sourceUrl: 'https://www.cookcountyboardofreview.com/appeal-calendar',
        finalUrl: 'https://www.cookcountyboardofreview.com/appeal-calendar' }
      s.townships.berwyn.stages.bor = s.townships.berwyn.stages.assessor
    }
    expect(planTownshipOpening(i).status).toBe('held_for_manual_approval')
    i.snapshot!.sources.bor!.authority = 'cook_county_assessor'
    reason(i, 'source_unverified')
  })
  it('expires held review at exact Chicago midnight, not a minute later', () => {
    const i = input(); i.now = '2026-12-18T05:59:45.123Z'
    i.previous!.observedAt = '2026-12-17T05:59:50Z'
    i.previous!.snapshot!.sources.assessor!.retrievedAt = '2026-12-17T05:59:40Z'
    i.snapshot!.sources.assessor!.retrievedAt = i.now
    i.suppression!.checkedAt = i.now
    const p = planTownshipOpening(i)
    if (p.status !== 'held_for_manual_approval') throw Error(JSON.stringify(p))
    expect(p.candidate.reviewExpiresAt).toBe('2026-12-18T06:00:00.000Z')
  })
  it('refuses exact consent/suppression expiry and consent after prior observation', () => {
    const i = input(); i.consent!.grantedAt = '2026-11-17T15:00:00Z'; reason(i, 'consent_invalid')
    i.consent = input().consent; i.suppression!.checkedAt = '2026-12-17T14:45:00Z'
    reason(i, 'suppression_not_clear')
    i.suppression = input().suppression; i.consent!.grantedAt = '2026-12-17T14:00:00Z'
    reason(i, 'transition_unverified')
  })
  it('keeps event identities distinct by recipient and stage, without date-revision duplicates', () => {
    const a = input(); const b = input(); b.consent!.recipientKey = 'recipient-2'
    const pa = planTownshipOpening(a); const pb = planTownshipOpening(b)
    if (pa.status !== 'held_for_manual_approval' || pb.status !== 'held_for_manual_approval') throw Error('held')
    expect(pa.candidate.dedupeKey).not.toBe(pb.candidate.dedupeKey)
    a.consent!.grantedAt = '2026-12-16T17:45:00Z'
    a.history!.keys = [pa.candidate.dedupeKey]
    reason(a, 'duplicate')
  })
  it('rejects malformed UTC calendar instants instead of rolling them forward', () => {
    const i = input(); i.now = '2026-02-30T00:00:00Z'; reason(i, 'clock_invalid')
    i.now = input().now; i.snapshot!.sources.assessor!.retrievedAt = '2026-12-17T09:00:00'
    reason(i, 'source_unverified')
  })
  it('does not plan on a later day or after closure', () => {
    for (const now of ['2026-12-18T15:00:00Z', '2026-12-31T15:00:00Z']) {
      const i = input(); i.now = now; i.snapshot!.sources.assessor!.retrievedAt = now
      i.suppression!.checkedAt = now
      expect(planTownshipOpening(i).status).toBe('suppressed')
    }
  })
})
