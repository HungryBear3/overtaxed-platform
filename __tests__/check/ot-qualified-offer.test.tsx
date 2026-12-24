/** @jest-environment jsdom */
// Offline synthetic UI integration, NOT signed policy, live county or payment proof.
import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import HomePage from '@/components/ot-design/HomePage'
import { FreeCheckResult, type Result } from '@/components/check/FreeCheckResult'
import { canonicalFreeCheckOutcome } from '@/lib/free-check-outcome-contract'
import { CC_02, CC_11 } from '@/lib/copy/canonical'
import { NEUTRAL_REPORT_NAME, NEUTRAL_REPORT_LIMITS } from '@/lib/copy/neutral-report'
import CheckPage from '@/app/check/page'
import CheckoutPage from '@/components/ot-design/CheckoutPage'

const mockPush = jest.fn()
/** Only the checkout tests turn preview mode off; every other test keeps the real gate. */
let mockPreviewOff = false
jest.mock('@/app/ot-design.css', () => ({}))
jest.mock('next/navigation', () => ({
  ...jest.requireActual<typeof import('next/navigation')>('next/navigation'),
  useRouter: () => ({ push: mockPush }),
}))
jest.mock('@/lib/marketing/preview-gate-client', () => {
  const actual = jest.requireActual<typeof import('@/lib/marketing/preview-gate-client')>('@/lib/marketing/preview-gate-client')
  return { ...actual, isClientPreviewStubMode: () => (mockPreviewOff ? false : actual.isClientPreviewStubMode()) }
})

/** Noon in Chicago, inside the fictional window below and on the retrieval day. */
const FIXTURE_NOW = new Date('2026-09-15T17:00:00.000Z')
const originalFetch = global.fetch
/** Only the date is frozen. Real timers keep waitFor and React scheduling as they were. */
function freezeDate() {
  jest.useFakeTimers({
    now: FIXTURE_NOW,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  })
}

// FICTIONAL window, complete and fresh at FIXTURE_NOW. Nothing was retrieved from the county.
const open = { township: 'Lake View', status: 'open', openDate: '2026-09-01', closeDate: '2026-09-30', filingUrl: 'https://www.cookcountyassessoril.gov/online-appeals', note: null, pendingReason: null, sourceUrl: 'https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines', retrievedAt: '2026-09-15T16:55:00.000Z', freshnessExpiresAt: '2026-09-15T17:15:00.000Z', showDates: true, showCountdown: true, allowCheckout: true, allowDeadlineCta: true, allowReminderSignup: false }
function fixture(patch: Record<string, unknown> = {}): Result {
  return {
    success: true, disclosure: CC_02,
    outcome: canonicalFreeCheckOutcome('supportive', null),
    subject: { pin: '14-00-000-000-0050', address: '1234 N SAMPLE ST', city: 'CHICAGO', zipCode: '60600', township: 'Lake View', neighborhoodCode: '73012', taxYear: 2026, assessedTotalValue: 30000, marketValue: null },
    compCount: 3,
    comps: ['0010','0020','0030'].map(suffix => ({ pin: `14-00-000-000-${suffix}`, address: `${suffix} N SAMPLE ST`, city: 'CHICAGO', assessedValue: 24000, squareFeet: 1500, marketValue: null, yearBuilt: 1950, propertyClass: '203' })),
    sharedMetric: { version: 'ot-shared-metric/v1', metric: 'MEDIAN_ASSESSED_PER_BUILDING_SQFT', unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT', cohortRule: 'FREE_ELIGIBLE_POOL_MATCH_V1', stage: 'mailed', taxYear: 2026, subjectExcluded: true, subjectAssessedCentsPerBuildingSqft: 2000, subjectAssessedTotalCents: 3000000, comparableMedian: { unit: 'ASSESSED_USD_CENTS_PER_BUILDING_SQFT', status: 'COMPUTED', value: 1600, count: 3, minimumCount: 3 }, sampleAdequacy: 'NOT_QUALIFIED', claims: 'ASSESSED_VALUES_ONLY_NO_MARKET_VALUE_NO_SAVINGS' },
    comparisonEvidence: { selectionRuleId: 'synthetic-rule', stage: 'mailed', taxYear: 2026, candidateCount: 9, candidateAcceptedCount: 3, candidateRejectedByReason: {}, candidateExcludedCount: 0, candidateExcludedByReason: {}, candidatePoolSha256: '0'.repeat(64), poolDispositionsSha256: '0'.repeat(64), sourceDatasetIds: [], sourceResponseCount: 12, collectorProtections: [], retrievedAt: '2026-09-15T15:00:00.000Z', upstreamAtomicGuarantee: 'NOT_ESTABLISHED' },
    avgComparableAssessedValue: null, equityRatio: null, targetEquityRatio: 10, avgCompEquityRatio: null, assessmentGap: null, potentialOverpaymentPerYear: null, potentialOverpayment3Year: null, appealArgumentText: null, appealWindowStatus: open, propertyCharacteristics: null, source: 'Cook County Open Data', ...patch,
  } as unknown as Result
}
async function home(result: Result, neutralReport = true) {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => result })
  render(<HomePage neutralReport={neutralReport} />)
  fireEvent.change(screen.getAllByPlaceholderText('123 S Sample Ave, La Grange IL')[1], { target: { value: '1234 N Sample St, Chicago IL 60600' } })
  fireEvent.click(screen.getByRole('button', { name: /check my assessment/i }))
  await waitFor(() => expect(document.querySelector('.ot-check-result')).not.toBeNull())
  return document.querySelector('.ot-check-result') as HTMLElement
}
function expectDisclosure(panel: HTMLElement) {
  expect(panel.textContent).toContain(CC_02)
  expect(panel.textContent).toContain('Your assessed value per building sq ft: $20.00')
  expect(panel.textContent).toContain('Comparable median (3 properties, you excluded): $16.00')
  expect(panel.textContent).toContain('+25.0%')
  expect(panel.textContent).toContain('3 of 9 parcels in the neighborhood pool met the selection rule')
  expect(panel.textContent).toContain('Assessed values only, not market value or savings')
}
function expectNoOffer(panel: HTMLElement) {
  expect(panel.querySelectorAll('a[href^="/checkout"],a[href^="/auth/signup"],a[href="/pricing"]')).toHaveLength(0)
}
beforeEach(() => { Object.defineProperty(window, 'scrollTo', { value: jest.fn(), writable: true }); sessionStorage.clear(); freezeDate() })
afterEach(() => { cleanup(); jest.restoreAllMocks(); jest.useRealTimers(); global.fetch = originalFetch })

const LEGACY_OFFER = 'DIY Appeal Packet $69'
function expectOffer(container: HTMLElement, neutralReport: boolean) {
  const links = container.querySelectorAll('a[href="/checkout?plan=diy"]')
  expect(links).toHaveLength(1)
  expect(links[0].textContent).toBe(neutralReport ? `${NEUTRAL_REPORT_NAME} $69` : LEGACY_OFFER)
  expect(container.querySelectorAll('a[href="/pricing"]')).toHaveLength(1)
  if (neutralReport) {
    expect(container.textContent).toContain(NEUTRAL_REPORT_LIMITS)
    expect(container.textContent).not.toContain('DIY Appeal Packet')
  } else {
    expect(container.textContent).not.toContain(NEUTRAL_REPORT_LIMITS)
    expect(container.textContent).not.toContain(NEUTRAL_REPORT_NAME)
  }
}

describe('checkout acknowledgment gate: offline synthetic component integration', () => {
  beforeEach(() => { mockPreviewOff = true; mockPush.mockClear() })
  afterEach(() => { mockPreviewOff = false })

  async function gatedCheckout(neutralReport: boolean, status: string, recordsYear?: number) {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ code: 'T2_ACKNOWLEDGMENT_REQUIRED', acknowledgmentToken: 'synthetic-token', recordsYear, window: { township: 'Lake View', status } }),
    })
    global.fetch = fetchMock
    const { container } = render(<CheckoutPage neutralReport={neutralReport} />)
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Sample' } })
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Person' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'sample@example.com' } })
    fireEvent.change(screen.getByLabelText('Property address'), { target: { value: '1234 N Sample St, Chicago IL 60600' } })
    const form = container.querySelector('form') as HTMLFormElement
    fireEvent.submit(form)
    await screen.findByRole('status')
    const sessionCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/checkout/session')
    expect(sessionCalls()).toHaveLength(1)
    return { container, form, sessionCalls }
  }

  test.each(['closed','upcoming'])('explicit dated records consent for %s', async status => {
    const {form,sessionCalls} = await gatedCheckout(true,status,2026)
    expect(screen.getByRole('status').textContent).toContain('2026 assessment records')
    expect(screen.getByRole('status').textContent).toContain(status === 'closed' ? 'is closed' : 'has not opened')
    const ack = screen.getByRole('checkbox') as HTMLInputElement
    expect(ack.checked).toBe(false)
    await act(async () => { fireEvent.submit(form) })
    expect(sessionCalls()).toHaveLength(1)
    fireEvent.click(ack)
    await act(async () => { fireEvent.submit(form) })
    expect(JSON.parse(sessionCalls()[1][1].body)).toMatchObject({recordsOnly:true, analysisAcknowledged:true})
  })

  test.each([true, false])('open T2 acknowledgment follows product and requires consent: neutral=%s', async neutral => {
    const { form, sessionCalls } = await gatedCheckout(neutral, 'open')
    const status = screen.getByRole('status')
    expect(status.textContent).toContain(neutral ? NEUTRAL_REPORT_NAME : 'you review it, sign it, and file it')
    expect(status.textContent).not.toMatch(/analysis only|isn.t confirmed|case for an appeal|not been charged/i)
    const ack = screen.getByRole('checkbox') as HTMLInputElement
    expect(ack.checked).toBe(false)
    await act(async () => { fireEvent.submit(form) })
    expect(sessionCalls()).toHaveLength(1)
    fireEvent.click(ack)
    await act(async () => { fireEvent.submit(form) })
    expect(sessionCalls()).toHaveLength(2)
    expect(JSON.parse(sessionCalls()[1][1].body)).toMatchObject({tier:'T2', analysisAcknowledged:true, acknowledgmentToken:'synthetic-token'})
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  })

  test.each(['closed', 'unknown', 'future_cycle'])('neutral checkout refuses a %s window without appeal-analysis copy', async status => {
    const { container, form, sessionCalls } = await gatedCheckout(true, status)
    expect(screen.getByRole('status').textContent).toContain('We cannot accept this order')
    expect(screen.getByRole('status').textContent).toContain('You have not been charged')
    expect(container.querySelector('input[type="checkbox"]')).toBeNull()
    expect(container.textContent).not.toMatch(/assessment analysis|ordering analysis|case for an appeal|appeal window|fileable appeal/i)
    expect((screen.getByRole('button', { name: 'Payment unavailable' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Confirm and continue' })).toBeNull()

    // A submit event that bypasses the disabled button is still refused locally.
    await act(async () => { fireEvent.submit(form) })
    expect(sessionCalls()).toHaveLength(1)
    expect(mockPush).not.toHaveBeenCalled()

    // Another property can still be checked.
    fireEvent.change(screen.getByLabelText('Property address'), { target: { value: '5678 N Sample St, Chicago IL 60600' } })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Payment unavailable' })).toBeNull()
  })

  test.each([
    ['closed', "I'm ordering analysis only"],
    ['unknown', "I'm ordering an assessment analysis now"],
  ])('legacy checkout keeps its %s acknowledgment flow', async (status, copy) => {
    const { container, form, sessionCalls } = await gatedCheckout(false, status)
    expect(screen.getByRole('status').textContent).toContain(copy)
    const confirm = screen.getByRole('button', { name: 'Confirm and continue' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.click(container.querySelector('input[type="checkbox"]') as HTMLInputElement)
    expect(confirm.disabled).toBe(false)
    fireEvent.submit(form)
    await waitFor(() => expect(sessionCalls()).toHaveLength(2))
    expect(JSON.parse(sessionCalls()[1][1].body)).toMatchObject({ tier: 'T2', analysisAcknowledged: true, acknowledgmentToken: 'synthetic-token' })
    await screen.findByRole('button', { name: 'Confirm and continue' })
  })
})

describe('OT qualified offer: offline synthetic component integration', () => {
  test('qualified legacy homepage names only the product at checkout', async () => {
    const panel = await home(fixture(), false)
    expectDisclosure(panel)
    expect(panel.querySelector('a[href="/checkout?plan=diy"]')?.textContent).toBe(LEGACY_OFFER)
    expect(panel.textContent).not.toContain(NEUTRAL_REPORT_NAME)
    expect(panel.textContent).not.toContain(NEUTRAL_REPORT_LIMITS)
    expect(panel.querySelector('a[href^="https://www.cookcountyassessoril.gov/"]')).not.toBeNull()
  })
  test('qualified canonical verified-open homepage offers neutral $69 with math/source disclosure', async () => {
    const panel = await home(fixture())
    expectDisclosure(panel)
    expect(panel.querySelector('a[href="/checkout?plan=diy"]')?.textContent).toBe(`${NEUTRAL_REPORT_NAME} $69`)
    expect(panel.textContent).toContain(NEUTRAL_REPORT_LIMITS)
    expect(panel.textContent).not.toMatch(/DIY Appeal Packet|Start Your Appeal|estimated savings/i)
    expect(panel.querySelector('a[href^="https://www.cookcountyassessoril.gov/"]')).not.toBeNull()
  })
  test('qualified homepage keeps the county free-filing alternative explicit', async () => {
    const panel = await home(fixture())
    expect(panel.querySelector('a[href^="https://www.cookcountyassessoril.gov/"]')).not.toBeNull()
    expect(panel.textContent).toMatch(/at no cost|filing route is free|file[^.]*for free/i)
  })
  test('qualified /check surface offers the same neutral $69 report (acceptance, not characterization)', () => {
    const { container } = render(<FreeCheckResult result={fixture()} neutralReport />)
    expectDisclosure(container)
    expect(container.querySelector('a[href="/checkout?plan=diy"]')?.textContent).toBe(`${NEUTRAL_REPORT_NAME} $69`)
    expect(container.textContent).toContain(NEUTRAL_REPORT_LIMITS)
  })
  const offerBranches = [
    { branch: 'argument card', patch: { appealArgumentText: 'Synthetic argument text.' }, shown: 'Your appeal argument', hidden: 'What happens next' },
    { branch: 'next-steps card', patch: {}, shown: 'What happens next', hidden: 'Your appeal argument' },
  ]
  describe.each([true, false])('/check offer with neutralReport=%s', neutralReport => {
    test.each(offerBranches)('$branch names the product checkout will sell', ({ patch, shown, hidden }) => {
      const { container } = render(<FreeCheckResult result={fixture(patch)} neutralReport={neutralReport} />)
      expect(container.textContent).toContain(shown)
      expect(container.textContent).not.toContain(hidden)
      expectOffer(container, neutralReport)
    })
    test.each(offerBranches)('$branch withholds the offer for closed and expired windows', ({ patch }) => {
      const windows = [
        { ...open, status: 'closed', closeDate: '2026-09-14' },
        { ...open, freshnessExpiresAt: '2026-09-15T16:59:59.000Z' },
      ]
      for (const appealWindowStatus of windows) {
        const { container } = render(<FreeCheckResult result={fixture({ ...patch, appealWindowStatus })} neutralReport={neutralReport} />)
        expectNoOffer(container)
        expect(container.textContent).not.toContain(NEUTRAL_REPORT_LIMITS)
        cleanup()
      }
    })
    test('the check page passes the server checkout flag through the wrapper', () => {
      const prior = process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED
      process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED = String(neutralReport)
      try {
        sessionStorage.setItem('freeCheckResult_v2', JSON.stringify(fixture()))
        const { container } = render(<CheckPage />)
        expectOffer(container.querySelector('main') as HTMLElement, neutralReport)
      } finally {
        if (prior === undefined) delete process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED
        else process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED = prior
      }
    })
  })
  const withheld = [
    ['inconclusive', canonicalFreeCheckOutcome('insufficient_evidence', 'no_comparable_level')],
    ['unknown window', canonicalFreeCheckOutcome('supportive', 'window_unverified')],
    ['unsigned policy', canonicalFreeCheckOutcome('insufficient_evidence', 'eligibility_policy_unsigned')],
    ['no outcome', null],
  ] as const
  test.each(withheld)('%s stays withheld on both mounted result surfaces', async (_label, outcome) => {
    const result = fixture({ outcome })
    const panel = await home(result)
    expectNoOffer(panel)
    expect(panel.querySelector('a[href^="https://www.cookcountyassessoril.gov/"]')).not.toBeNull()
    cleanup()
    const { container } = render(<FreeCheckResult result={result} />)
    expectNoOffer(container)
    expect(container.querySelector('a[href^="https://www.cookcountyassessoril.gov/"]')).not.toBeNull()
  })
  test('contradictory qualified outcome plus unknown window fails closed on homepage', async () => {
    expectNoOffer(await home(fixture({ appealWindowStatus: { ...open, status: 'unknown', pendingReason: 'unverified', showDates: false, allowCheckout: false, allowDeadlineCta: false } })))
  })
  test.each(['open', 'closed', 'upcoming'])('/check attributes each dated Assessor banner: %s', status => {
    const dates = status === 'closed' ? { closeDate: '2026-09-14' } : status === 'upcoming' ? { openDate: '2026-09-16' } : {}
    const { container } = render(<FreeCheckResult result={fixture({ appealWindowStatus: { ...open, ...dates, status } })} />)
    expect(container.textContent).toContain('Deadline shown as published by Cook County Assessor and retrieved')
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(open.retrievedAt)
    expect(container.querySelector('a[href="' + open.sourceUrl + '"]')?.textContent).toContain('View the official source')
  })
  test('home does not assert a closed window after expiry', async () => {
    const panel = await home(fixture({ appealWindowStatus: { ...open, status: 'closed', closeDate: '2026-09-14', freshnessExpiresAt: FIXTURE_NOW.toISOString() } }))
    expect(panel.textContent).toContain('No verified date')
    expect(panel.textContent).not.toContain('Appeal window closed')
  })
  test('home distinguishes a closed Assessor stage from Board of Review', async () => {
    const panel = await home(fixture({ appealWindowStatus: { ...open, status: 'closed', closeDate: '2026-09-14' } }))
    expect(panel.textContent).toContain('The Assessor window for Lake View is not open')
    expect(panel.textContent).toContain('Board of Review')
    expectNoOffer(panel)
  })
  function expectWindowWithheld(container: HTMLElement) {
    expectNoOffer(container)
    expect(container.textContent).toContain('Appeal window dates not confirmed for Lake View')
    expect(container.textContent).not.toMatch(/OPEN NOW|Deadline:|File your appeal now|Request township updates|September 30, 2026/)
  }
  test('/check closed window shows the Assessor closed date, separates the Board of Review and promises nothing', () => {
    // Capability flags are left contradictory on purpose: closed must still deny them.
    const { container } = render(<FreeCheckResult result={fixture({ appealWindowStatus: { ...open, status: 'closed', openDate: '2026-08-01', closeDate: '2026-09-14', allowReminderSignup: true } })} />)
    expect(container.textContent).toContain('Lake View Assessor appeal window is closed')
    expect(container.textContent).toContain('Assessor filing closed September 14, 2026')
    expect(container.textContent).toContain('Board of Review')
    expect(container.textContent).toContain(CC_11)
    expect(container.textContent).not.toMatch(/Opens around|August 1, 2026|to be notified|File your appeal now|Request township updates/)
    expectNoOffer(container)
  })
  const unverifiable: Array<[string, Record<string, unknown>]> = [
    ['missing source', { sourceUrl: undefined }],
    ['non-Assessor source', { sourceUrl: 'https://example.com/assessment-calendar-and-deadlines' }],
    ['missing retrieval', { retrievedAt: null }],
    ['prior-day retrieval', { retrievedAt: '2026-09-14T18:00:00.000Z' }],
    ['future retrieval', { retrievedAt: '2026-09-15T17:10:00.000Z' }],
    ['missing expiry', { freshnessExpiresAt: undefined }],
    ['past expiry', { freshnessExpiresAt: '2026-09-15T16:59:59.000Z' }],
    ['overlong expiry', { freshnessExpiresAt: '2026-09-16T17:00:00.000Z' }],
    ['missing open date', { openDate: null }],
    ['impossible date', { openDate: '2026-02-31' }],
    ['reversed dates', { openDate: '2026-09-30', closeDate: '2026-09-01' }],
    ['status contradicting the dates', { openDate: '2026-08-01', closeDate: '2026-09-14' }],
  ]
  test.each(unverifiable)('/check withholds dates, actions and checkout for %s', (_label, patch) => {
    const { container } = render(<FreeCheckResult result={fixture({ appealWindowStatus: { ...open, allowReminderSignup: true, ...patch } })} />)
    expectWindowWithheld(container)
  })
  test('/check withholds an expired window restored from JSON', () => {
    const restored = JSON.parse(JSON.stringify(fixture())) as Result
    jest.setSystemTime(new Date(open.freshnessExpiresAt))
    const { container } = render(<FreeCheckResult result={restored} />)
    expectWindowWithheld(container)
  })
  test.each([
    { label: 'serving expiry', now: FIXTURE_NOW, patch: {}, minutes: 15 },
    { label: 'Chicago midnight', now: new Date('2026-09-16T04:55:00.000Z'), patch: { retrievedAt: '2026-09-16T04:50:00.000Z', freshnessExpiresAt: '2026-09-16T05:10:00.000Z' }, minutes: 5 },
  ])('/check timer retires a mounted window at $label', ({ now, patch, minutes }) => {
    jest.useFakeTimers({ now })
    const { container } = render(<FreeCheckResult result={fixture({ appealWindowStatus: { ...open, ...patch } })} />)
    act(() => { jest.advanceTimersByTime(minutes * 60_000 - 1) })
    expect(container.textContent).toContain('Deadline: September 30, 2026')
    expect(container.querySelector('a[href="/checkout?plan=diy"]')).not.toBeNull()
    act(() => { jest.advanceTimersByTime(1) })
    expectWindowWithheld(container)
  })
  test.each(['focus', 'pageshow', 'visibilitychange'])('/check retires an expired window on %s and a clock rollback cannot revive it', type => {
    const result = fixture()
    const { container, rerender } = render(<FreeCheckResult result={result} />)
    expect(container.textContent).toContain('OPEN NOW')
    jest.setSystemTime(new Date(open.freshnessExpiresAt))
    const target: EventTarget = type === 'visibilitychange' ? document : window
    act(() => { target.dispatchEvent(new Event(type)) })
    expectWindowWithheld(container)
    jest.setSystemTime(FIXTURE_NOW)
    rerender(<FreeCheckResult result={result} />)
    expectWindowWithheld(container)
  })
  test('contradictory qualified outcome plus unknown window fails closed on /check', () => {
    const { container } = render(<FreeCheckResult result={fixture({ appealWindowStatus: { ...open, status: 'unknown', pendingReason: 'unverified', showDates: false, allowCheckout: false, allowDeadlineCta: false } })} />)
    expectNoOffer(container)
  })
})
