import { createHash, randomBytes } from 'node:crypto';

/** OFFLINE PROTOTYPE ONLY. No route, provider, dispatch operation or persistent store.
 * Connect a trusted server authentication adapter to TrustedReportContext; never
 * construct it from request JSON. issueReceipt is server-only and must receive a
 * canonical server-computed snapshot, NOT browser report data. Only requestReport
 * and setOpeningPreference consume untrusted JSON. No free-result access gate.
 *
 * Receipt consumption + held outbox insertion are synchronous within this local
 * process. A future durable adapter MUST implement both in one atomic transaction,
 * with current recipient/suppression checks. This Map store is NOT multi-worker,
 * restart-safe, or suitable for production. Held does not mean sent or scheduled.
 */
export interface TrustedReportContext { ownerId: string; sessionId: string }
export interface ReportSnapshot { reportId: string; text: string }
export interface SyntheticRecipient {
  ownerId: string;
  email: string;
  verified: boolean;
  suppression: 'clear' | 'blocked' | 'unknown';
}
export interface HeldReportRequest {
  id: string;
  status: 'held';
  purpose: 'requested-report';
  ownerId: string;
  recipient: string;
  snapshot: ReportSnapshot;
  requestedAt: number;
}
export interface OpeningPreference { ownerId: string; enabled: boolean; updatedAt: number }
export interface ReportRequestService {
  /** Synthetic trusted-store seeding only; never expose as an HTTP handler. */
  setRecipient(recipient: SyntheticRecipient): void;
  issueReceipt(context: TrustedReportContext, snapshot: ReportSnapshot, ttlMs?: number): { receipt: string; expiresAt: number };
  requestReport(context: TrustedReportContext | null, body: unknown): { status: 'held' | 'denied' };
  /** Independent explicit opening-notification preference; not marketing consent.
   * Records intent only: does not enroll a sequence or queue/send any message. */
  setOpeningPreference(context: TrustedReportContext | null, body: unknown): { status: 'saved' | 'denied' };
  /** Local synthetic diagnostics only. Never return from a public endpoint. */
  inspect(): { outbox: HeldReportRequest[]; openingPreferences: OpeningPreference[] };
}
interface StoredReceipt {
  context: TrustedReportContext;
  recipient: string;
  snapshot: ReportSnapshot;
  issuedAt: number;
  expiresAt: number;
}
const denied = () => ({ status: 'denied' as const });
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
function validContext(value: TrustedReportContext | null): value is TrustedReportContext {
  return !!value && nonempty(value.ownerId) && nonempty(value.sessionId);
}
function singleField(value: unknown, key: string): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Reflect.ownKeys(value).length === 1
    && Object.prototype.hasOwnProperty.call(value, key)
    && Object.getOwnPropertyDescriptor(value, key)?.get === undefined;
}
function eligible(value: SyntheticRecipient | undefined): value is SyntheticRecipient {
  return !!value && value.verified === true && value.suppression === 'clear';
}
function digest(receipt: string): string {
  return createHash('sha256').update(receipt).digest('hex');
}

export function createLocalReportRequestService(options: { now?: () => number } = {}): ReportRequestService {
  if (typeof window !== 'undefined') throw new Error('Server-only report request service');
  const now = options.now ?? Date.now;
  const recipients = new Map<string, SyntheticRecipient>();
  const receipts = new Map<string, StoredReceipt>();
  const outbox: HeldReportRequest[] = [];
  const preferences = new Map<string, OpeningPreference>();
  const timestamp = () => {
    const value = now();
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  };
  return {
    setRecipient(recipient) {
      if (!nonempty(recipient.ownerId) || typeof recipient.email !== 'string'
        || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.email)
        || typeof recipient.verified !== 'boolean'
        || !['clear', 'blocked', 'unknown'].includes(recipient.suppression)) {
        throw new Error('Invalid synthetic recipient');
      }
      recipients.set(recipient.ownerId, { ...recipient });
    },
    issueReceipt(context, snapshot, ttlMs = 15 * 60 * 1000) {
      const time = timestamp();
      const recipient = validContext(context) ? recipients.get(context.ownerId) : undefined;
      if (time === null || !validContext(context) || !eligible(recipient)
        || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 15 * 60 * 1000
        || !Number.isSafeInteger(time + ttlMs)
        || !snapshot || !nonempty(snapshot.reportId) || !nonempty(snapshot.text)
        || snapshot.text.length > 100000) throw new Error('Cannot issue report receipt');
      // Expired records are dropped opportunistically; no background jobs exist.
      for (const [key, record] of receipts) if (record.expiresAt <= time) receipts.delete(key);
      const receipt = randomBytes(32).toString('hex');
      const expiresAt = time + ttlMs;
      receipts.set(digest(receipt), {
        context: { ownerId: context.ownerId, sessionId: context.sessionId },
        recipient: recipient.email,
        snapshot: { reportId: snapshot.reportId, text: snapshot.text },
        issuedAt: time, expiresAt,
      });
      return { receipt, expiresAt };
    },
    requestReport(context, body) {
      if (!validContext(context) || !singleField(body, 'receipt')
        || typeof body.receipt !== 'string' || !/^[a-f0-9]{64}$/.test(body.receipt)) return denied();
      const key = digest(body.receipt);
      const record = receipts.get(key);
      const time = timestamp();
      const recipient = recipients.get(context.ownerId);
      if (!record || time === null || time < record.issuedAt || time >= record.expiresAt
        || record.context.ownerId !== context.ownerId || record.context.sessionId !== context.sessionId
        || !eligible(recipient) || recipient.email !== record.recipient) return denied();
      const entry: HeldReportRequest = {
        id: randomBytes(16).toString('hex'), status: 'held', purpose: 'requested-report',
        ownerId: context.ownerId, recipient: record.recipient,
        snapshot: { ...record.snapshot }, requestedAt: time,
      };
      // No await/callback between gate, insertion and consumption: local atomicity only.
      outbox.push(entry);
      receipts.delete(key);
      return { status: 'held' };
    },
    setOpeningPreference(context, body) {
      if (!validContext(context) || !singleField(body, 'enabled') || typeof body.enabled !== 'boolean') return denied();
      const time = timestamp();
      if (time === null || (body.enabled && !eligible(recipients.get(context.ownerId)))) return denied();
      preferences.set(context.ownerId, { ownerId: context.ownerId, enabled: body.enabled, updatedAt: time });
      return { status: 'saved' };
    },
    inspect() {
      return {
        outbox: outbox.map(entry => ({ ...entry, snapshot: { ...entry.snapshot } })),
        openingPreferences: Array.from(preferences.values(), entry => ({ ...entry })),
      };
    },
  };
}
