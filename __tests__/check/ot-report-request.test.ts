/** @jest-environment node */
import { createLocalReportRequestService } from '../../lib/ot-report-request';

const owner = { ownerId: 'fictional-owner', sessionId: 'fictional-session' };
const recipient = { ownerId: owner.ownerId, email: 'reader@example.invalid', verified: true, suppression: 'clear' as const };
const snapshot = { reportId: 'fictional-report', text: 'Synthetic report only.' };
function fixture() {
  let now = 1000;
  const service = createLocalReportRequestService({ now: () => now });
  service.setRecipient(recipient);
  const issued = service.issueReceipt(owner, snapshot, 100);
  return { service, issued, advance: (value: number) => { now = value; } };
}

describe('isolated OT transactional report request', () => {
  test('holds exactly the server snapshot and verified recipient; never sends or enrolls', () => {
    const { service, issued } = fixture();
    expect(service.requestReport(owner, { receipt: issued.receipt })).toEqual({ status: 'held' });
    expect(service.inspect().outbox).toEqual([expect.objectContaining({
      status: 'held', purpose: 'requested-report', recipient: recipient.email, snapshot,
    })]);
    expect(service.inspect().openingPreferences).toEqual([]);
    expect(Object.keys(service)).not.toContain('send');
  });
  test('random 256-bit receipts differ and are not retained in inspection', () => {
    const { service, issued } = fixture();
    const other = service.issueReceipt(owner, snapshot, 100);
    expect(issued.receipt).toMatch(/^[a-f0-9]{64}$/);
    expect(other.receipt).not.toBe(issued.receipt);
    expect(JSON.stringify(service.inspect())).not.toContain(issued.receipt);
    expect(Object.keys(issued).sort()).toEqual(['expiresAt', 'receipt']);
  });
  test('replay has one held entry only', async () => {
    const { service, issued } = fixture();
    const results = await Promise.all(Array.from({ length: 8 }, () => Promise.resolve().then(() => service.requestReport(owner, { receipt: issued.receipt }))));
    expect(results.filter(r => r.status === 'held')).toHaveLength(1);
    expect(service.inspect().outbox).toHaveLength(1);
  });
  test.each([{ ...owner, ownerId: 'other' }, { ...owner, sessionId: 'other' }, null])('rejects mismatched or absent trusted context %p', context => {
    const { service, issued } = fixture();
    expect(service.requestReport(context, { receipt: issued.receipt })).toEqual({ status: 'denied' });
    expect(service.requestReport(owner, { receipt: issued.receipt })).toEqual({ status: 'held' });
  });
  test.each([1100, 1101, 999, NaN])('rejects expired or invalid clock %p', now => {
    const { service, issued, advance } = fixture(); advance(now);
    expect(service.requestReport(owner, { receipt: issued.receipt })).toEqual({ status: 'denied' });
    expect(service.inspect().outbox).toEqual([]);
  });
  test.each(['blocked', 'unknown'])('suppression %s vetoes request without consuming receipt', suppression => {
    const { service, issued } = fixture();
    service.setRecipient({ ...recipient, suppression: suppression as 'blocked' });
    expect(service.requestReport(owner, { receipt: issued.receipt })).toEqual({ status: 'denied' });
    expect(service.inspect().outbox).toEqual([]);
  });
  test('recipient verification is rechecked at request time', () => {
    const { service, issued } = fixture(); service.setRecipient({ ...recipient, verified: false });
    expect(service.requestReport(owner, { receipt: issued.receipt })).toEqual({ status: 'denied' });
  });
  test('recipient changes invalidate existing receipt even if new address is verified', () => {
    const { service, issued } = fixture(); service.setRecipient({ ...recipient, email: 'other@example.invalid' });
    expect(service.requestReport(owner, { receipt: issued.receipt })).toEqual({ status: 'denied' });
  });
  test.each([null, {}, { receipt: 'bad' }, { receipt: 'a'.repeat(64) }])('rejects invalid or unknown request %p', body => {
    const { service } = fixture(); expect(service.requestReport(owner, body)).toEqual({ status: 'denied' });
  });
  test.each(['email', 'snapshot', 'marketingConsent', 'openingPreference'])('rejects caller-controlled extra field %s', field => {
    const { service, issued } = fixture();
    expect(service.requestReport(owner, { receipt: issued.receipt, [field]: true })).toEqual({ status: 'denied' });
  });
  test('snapshot and inspection are detached from callers', () => {
    const { service } = fixture(); const original = { ...snapshot };
    const issued = service.issueReceipt(owner, original, 100); original.text = 'tampered';
    service.requestReport(owner, { receipt: issued.receipt });
    service.inspect().outbox[0].snapshot.text = 'tampered again';
    expect(service.inspect().outbox[0].snapshot).toEqual(snapshot);
  });
  test('opening preference is explicit, separate, reversible, and produces no mail', () => {
    const { service } = fixture();
    expect(service.setOpeningPreference(owner, {})).toEqual({ status: 'denied' });
    expect(service.setOpeningPreference(owner, { enabled: true })).toEqual({ status: 'saved' });
    expect(service.inspect().openingPreferences).toEqual([expect.objectContaining({ ownerId: owner.ownerId, enabled: true })]);
    expect(service.setOpeningPreference(owner, { enabled: false })).toEqual({ status: 'saved' });
    expect(service.inspect().openingPreferences[0].enabled).toBe(false);
    expect(service.inspect().outbox).toEqual([]);
  });
  test('opt-out works under suppression; opt-in does not', () => {
    const { service } = fixture(); service.setRecipient({ ...recipient, suppression: 'blocked' });
    expect(service.setOpeningPreference(owner, { enabled: true })).toEqual({ status: 'denied' });
    expect(service.setOpeningPreference(owner, { enabled: false })).toEqual({ status: 'saved' });
  });
  test.each([0, -1, NaN, Infinity, 900001, 1.5])('rejects unsafe TTL %p', ttl => {
    const { service } = fixture(); expect(() => service.issueReceipt(owner, snapshot, ttl)).toThrow();
  });
  test('cannot issue for absent/unverified recipient', () => {
    const service = createLocalReportRequestService();
    expect(() => service.issueReceipt(owner, snapshot)).toThrow();
    service.setRecipient({ ...recipient, verified: false });
    expect(() => service.issueReceipt(owner, snapshot)).toThrow();
  });
});
