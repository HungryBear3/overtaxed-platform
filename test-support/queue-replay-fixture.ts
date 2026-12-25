import type { QueueEvent, QueueEvidence } from '../lib/commerce/assessor-queue'
import type { ServiceReview } from '../lib/commerce/assessor-service'
export const at = Date.UTC(2026, 5, 1)
export const scope = { pin: '14000000000000', ownerRef: 'synthetic-owner', year: 2026, stage: 'assessor' } as const
export const review: ServiceReview = {
  ...scope, activeMonitoring: false, verifiedRecipient: true, reminder: 'none',
  filing: 'none', window: 'verified-open', eligible: true, practitionerVerified: true, capacity: true,
  authorization: { ...scope, valid: true },
  payment: { ...scope, status: 'settled', cents: 14900, currency: 'usd', recurring: false, priorServiceComplete: false },
}
function evidence(checkedAt: number): QueueEvidence {
  const bound = { scope, caseId: 'synthetic-case', checkedAt }
  return {
    practitioner: { ...bound, verified: true, eligible: true, capacity: true, validUntil: at + 60000 },
    window: { ...bound, status: 'verified-open', opensAt: at - 60000, closesAt: at + 60000 },
    filing: { ...bound, status: 'none' },
    consent: { ...bound, consentRef: 'synthetic-consent', status: 'valid', grantedAt: at - 1000, expiresAt: at + 60000 },
    payment: { ...bound, paymentRef: 'synthetic-payment', status: 'settled', cents: 14900, currency: 'usd', recurring: false, priorServiceComplete: false },
  }
}
export const enqueue = (): QueueEvent => ({ type: 'enqueue', caseId: 'synthetic-case', scope, at, evidence: evidence(at) })
export const handoff = (): QueueEvent => ({ type: 'handoff', caseId: 'synthetic-case', scope, at: at + 1000, evidence: evidence(at + 1000), review: {
  caseId: 'synthetic-case', scope, checkedAt: at + 1000, operatorRef: 'synthetic-operator', decision: 'approved',
  officialAuthorization: true, soleAuthority: true, smartFileReady: true, anonymizedSet: true, signedOriginals: true, evidenceComplete: true,
} })
