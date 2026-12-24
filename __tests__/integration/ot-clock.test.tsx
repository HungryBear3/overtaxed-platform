/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 *
 * The homepage countdown needs explicit permission, counts Chicago calendar
 * days, and disappears with every related window claim once it is stale.
 *
 * The homepage is driven through its real form with a stubbed route response.
 * Window views come from the real projection over a declared FICTIONAL snapshot.
 * The route handler is not executed and nothing contacts the county.
 */
import { spawnSync } from 'child_process'
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import HomePage from '@/components/ot-design/HomePage'
import { CC_02, CC_03, CC_10 } from '@/lib/copy/canonical'
import { NEUTRAL_REPORT_NAME, NEUTRAL_REPORT_PRICE, NEUTRAL_REPORT_LIMITS } from '@/lib/copy/neutral-report'
import { RESOLUTION_SOURCE, townshipKeyFromName, type TownshipResolution } from '@/lib/deadlines/township-resolution'
import { getFreeCheckAppealWindowStatus } from '@/lib/free-check-appeal-window'
import { canonicalFreeCheckOutcome } from '@/lib/free-check-outcome-contract'

const SOURCE = 'https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines'
const TOWNSHIP = 'Lake View'
const MINUTE = 60_000
const SERVING_MS = 15 * MINUTE
/** Noon in Chicago, daylight time. */
const NOW = '2026-03-10T17:00:00.000Z'
const CLOSE = '2026-03-20'
const CLOSE_LABEL = 'Lake View window closes Mar 20, 2026'
const CONTRACT_SUITE = 'county clock contract'
/** Set only in the child processes started at the bottom of this file. */
const CHILD_ZONE = process.env.OT_CLOCK_CHILD_ZONE

const setClock = (iso: string) => jest.setSystemTime(new Date(iso))
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString()
const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })

/** An open, eligible, fresh window at the current fake clock. All values fictional. */
function payload(windowOverrides: Record<string, unknown> = {}) {
  return {
    success: true,
    disclosure: CC_02,
    outcome: canonicalFreeCheckOutcome('supportive', null),
    subject: {
      pin: '99-99-999-999-9999',
      address: '1 FICTIONAL FIXTURE WAY',
      city: 'CHICAGO',
      zipCode: '60600',
      township: TOWNSHIP,
      assessedTotalValue: 30000,
      marketValue: null,
    },
    compCount: 0,
    comps: [],
    appealWindowStatus: {
      township: TOWNSHIP,
      status: 'open',
      openDate: '2026-01-01',
      closeDate: CLOSE,
      pendingReason: null,
      showDates: true,
      showCountdown: true,
      allowCheckout: true,
      sourceUrl: SOURCE,
      retrievedAt: isoIn(0),
      freshnessExpiresAt: isoIn(SERVING_MS),
      ...windowOverrides,
    },
    source: 'Cook County Open Data',
  }
}

const NO_WINDOW = {
  status: 'unknown',
  openDate: null,
  closeDate: null,
  pendingReason: 'source_unavailable',
  showDates: false,
  showCountdown: false,
  allowCheckout: false,
  sourceUrl: null,
  retrievedAt: null,
  freshnessExpiresAt: null,
}

/** Submit the real hero form of an already rendered page. */
async function runCheck(windowOverrides: Record<string, unknown> = {}) {
  const data = payload(windowOverrides)
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => data }) as unknown as typeof fetch
  fireEvent.change(screen.getAllByPlaceholderText('123 S Sample Ave, La Grange IL')[1], {
    target: { value: '1 Fictional Fixture Way, Chicago IL 60600' },
  })
  const submit = screen.getByRole('button', { name: /check my assessment/i })
  await act(async () => {
    fireEvent.click(submit)
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })
  expect(document.querySelector('.ot-check-result')).not.toBeNull()
}

async function showResult(windowOverrides: Record<string, unknown> = {}, neutralReport = false) {
  const page = render(<HomePage neutralReport={neutralReport} />)
  await runCheck(windowOverrides)
  return page
}

function view() {
  const panel = document.querySelector('.ot-check-result') as HTMLElement
  const strip = panel.querySelector('.ot-deadline') as HTMLElement
  return {
    panel,
    strip,
    headline: strip.querySelector('.ot-deadline-c strong')?.textContent,
    provenance: panel.querySelector('[data-testid="township-deadline-provenance"]') as HTMLElement | null,
    offer: panel.querySelector('a[href="/checkout?plan=diy"]') as HTMLElement | null,
  }
}

function expectNoCountdown() {
  const { strip } = view()
  expect(strip.textContent).not.toContain('until close')
  expect(strip.textContent).not.toContain('Closes today')
  expect(strip.textContent).not.toMatch(/\d+ days?/)
  expect(strip.className).not.toContain('ot-deadline-urgent')
}

function expectDated() {
  const { strip, provenance } = view()
  expect(strip.textContent).toContain('window closes')
  expect(provenance).not.toBeNull()
}

/** No date, countdown, source claim or window-dependent offer is left. */
function expectSuppressed() {
  const { panel, strip, provenance, offer } = view()
  expectNoCountdown()
  expect(strip.textContent).not.toContain('window closes')
  expect(strip.textContent).not.toContain('Opens ')
  expect(strip.textContent).toContain('County calendar')
  expect(panel.textContent).not.toContain('Deadline shown as published by')
  expect(provenance).toBeNull()
  expect(offer).toBeNull()
}

type WindowModule = typeof import('@/lib/free-check-appeal-window')
type FixtureOptions = { synthetic?: boolean; openDate?: string; lastFileDate?: string; sourceUrl?: string }

/** FICTIONAL calendar data. Nothing here was retrieved from the county. */
function fictionalSnapshot(
  retrievedAt: string,
  { synthetic = false, openDate = '2026-01-01', lastFileDate = CLOSE, sourceUrl = SOURCE }: FixtureOptions = {},
) {
  return {
    schemaVersion: 1,
    synthetic,
    sources: {
      bor: null,
      assessor: {
        authority: 'cook_county_assessor',
        sourceUrl,
        finalUrl: sourceUrl,
        httpStatus: 200,
        retrievedAt,
        sourceUpdatedAt: null,
        contentSha256: 'a'.repeat(64),
        parseStatus: 'ok',
        parserVersion: 'offline-fixture',
      },
    },
    townships: {
      [townshipKeyFromName(TOWNSHIP)]: {
        townshipName: TOWNSHIP,
        stages: { assessor: { noticeDate: null, openDate, lastFileDate } },
      },
    },
  }
}

/** Load the real window module over a declared snapshot, isolated from HomePage. */
function windowModuleOver(snapshot: unknown): WindowModule {
  let loaded!: WindowModule
  jest.doMock('@/data/deadlines/cook-county.json', () => ({ __esModule: true, default: snapshot }))
  try {
    jest.isolateModules(() => {
      loaded = require('@/lib/free-check-appeal-window') as WindowModule
    })
  } finally {
    jest.dontMock('@/data/deadlines/cook-county.json')
  }
  return loaded
}

function identity(now: Date): TownshipResolution {
  return {
    inputKind: 'pin',
    normalizedPin: '99999999999999',
    normalizedAddress: null,
    townshipKey: townshipKeyFromName(TOWNSHIP),
    townshipName: TOWNSHIP,
    resolutionSource: RESOLUTION_SOURCE,
    resolvedAt: now.toISOString(),
  }
}

beforeEach(() => {
  jest.useFakeTimers({
    now: new Date(NOW),
    // React's async act needs these to be real.
    doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'performance'],
  })
  Object.defineProperty(window, 'scrollTo', { value: jest.fn(), writable: true, configurable: true })
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

afterEach(() => {
  cleanup()
  jest.restoreAllMocks()
  jest.clearAllTimers()
  jest.useRealTimers()
  Reflect.deleteProperty(document, 'visibilityState')
})

// Everything in this suite is repeated in fresh processes in other time zones.
describe(CONTRACT_SUITE, () => {
  if (CHILD_ZONE) {
    it('runs in the requested visitor time zone', () => {
      expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(CHILD_ZONE)
    })
  }

  it.each<[string, string, string, string]>([
    ['ten days out', NOW, '2026-03-20', '10 days'],
    ['the evening before the final day', '2026-03-10T01:00:00.000Z', '2026-03-10', '1 day'],
    ['the first minute of the final day', '2026-03-10T05:00:30.000Z', '2026-03-10', 'Closes today'],
    ['noon on the final day', NOW, '2026-03-10', 'Closes today'],
    ['late on the final day', '2026-03-11T04:50:00.000Z', '2026-03-10', 'Closes today'],
    ['across the spring clock change', '2026-03-07T18:00:00.000Z', '2026-03-09', '2 days'],
    ['across the fall clock change', '2026-10-31T17:00:00.000Z', '2026-11-02', '2 days'],
    ['across a year boundary', '2026-12-31T18:00:00.000Z', '2027-01-01', '1 day'],
  ])('counts Chicago calendar days %s', async (_label, now, closeDate, expected) => {
    setClock(now)
    await showResult({ closeDate })

    expectDated()
    expect(view().headline).toBe(expected)
  })

  it('labels the published final day without shifting it', async () => {
    await showResult()
    expect(view().strip.textContent).toContain(CLOSE_LABEL)
    expect(view().headline).toBe('10 days')
  })

  it('never shows a passed final day as closing today', async () => {
    setClock('2026-03-11T05:00:00.000Z')
    await showResult({ closeDate: '2026-03-10' })
    expectSuppressed()
  })

  it.each<[string, string]>([
    ['an ordinary day', '2026-03-11T04:55:00.000Z'],
    ['the spring clock-change day', '2026-03-09T04:55:00.000Z'],
    ['the fall clock-change day', '2026-11-02T05:55:00.000Z'],
  ])('expires at Chicago midnight after %s, before the 15 minutes are up', async (_label, now) => {
    setClock(now)
    await showResult({ closeDate: '2026-12-15' })

    advance(5 * MINUTE - 1)
    expectDated()
    advance(1)
    expectSuppressed()
  })
})

describe('countdown permission', () => {
  it.each<[string, unknown]>([
    ['false', false],
    ['missing', undefined],
    ['null', null],
    ['the string true', 'true'],
    ['the number 1', 1],
  ])('keeps the sourced date but no countdown when permission is %s', async (_label, showCountdown) => {
    await showResult({ showCountdown })

    const { strip, provenance } = view()
    expectNoCountdown()
    expect(strip.textContent).toContain(CLOSE_LABEL)
    expect(strip.textContent).not.toContain('No verified date')
    expect(provenance?.textContent).toContain('Deadline shown as published by Cook County Assessor')
    expect(provenance?.querySelector('a')?.getAttribute('href')).toBe(SOURCE)
  })

  it('shows the countdown when permission is exactly true', async () => {
    await showResult({ showCountdown: true })
    expect(view().headline).toBe('10 days')
    expect(view().strip.textContent).toContain('until close')
  })
})

describe('window view carries the canonical expiry', () => {
  it('copies the same expiry for a name and for a property record, without widening the name', () => {
    const now = new Date(NOW)
    const windows = windowModuleOver(fictionalSnapshot(NOW))
    const freshnessExpiresAt = '2026-03-10T17:15:00.000Z'

    expect(windows.getFreeCheckAppealWindowStatus(TOWNSHIP, now)).toMatchObject({
      freshnessExpiresAt,
      showDates: true,
      showCountdown: false,
      allowCheckout: false,
      allowDeadlineCta: false,
      allowReminderSignup: false,
    })
    expect(windows.appealWindowForIdentity(identity(now), now)).toMatchObject({
      freshnessExpiresAt,
      showDates: true,
      showCountdown: true,
      allowCheckout: true,
    })
  })

  it('returns a null expiry whenever the projection is unavailable', () => {
    const now = new Date(NOW)
    const stale = windowModuleOver(fictionalSnapshot('2026-03-08T17:00:00.000Z'))
    const synthetic = windowModuleOver(fictionalSnapshot(NOW, { synthetic: true }))

    for (const result of [
      stale.getFreeCheckAppealWindowStatus(TOWNSHIP, now),
      stale.appealWindowForIdentity(identity(now), now),
      synthetic.getFreeCheckAppealWindowStatus(TOWNSHIP, now),
      synthetic.appealWindowForIdentity(null, now),
      synthetic.getFreeCheckAppealWindowStatus(null, now),
      // The actual committed snapshot, which stays synthetic.
      getFreeCheckAppealWindowStatus(TOWNSHIP, now),
    ]) {
      expect(result).toMatchObject({ freshnessExpiresAt: null, showDates: false, showCountdown: false, allowCheckout: false })
    }
  })
})

describe('actual projections rendered by the homepage', () => {
  it('shows a name-only window with exact provenance and neither countdown nor offer', async () => {
    const sourceUrl = `${SOURCE}?fixture=1`
    const retrievedAt = '2026-03-10T10:00:00-05:00'
    const projected = windowModuleOver(fictionalSnapshot(retrievedAt, { sourceUrl }))
      .getFreeCheckAppealWindowStatus(TOWNSHIP, new Date(NOW))
    await showResult({ freshnessExpiresAt: undefined, ...projected })

    const { strip, provenance, offer } = view()
    expect(strip.textContent).toContain(CLOSE_LABEL)
    expect(provenance?.querySelector('a')?.getAttribute('href')).toBe(sourceUrl)
    expect(provenance?.querySelector('time')?.getAttribute('datetime')).toBe(retrievedAt)
    expect(offer).toBeNull()
    expectNoCountdown()

    advance(SERVING_MS)
    expectSuppressed()
  })

  it('shows an eligible window with its countdown and offer until the canonical expiry', async () => {
    const now = new Date(NOW)
    const projected = windowModuleOver(fictionalSnapshot(NOW)).appealWindowForIdentity(identity(now), now)
    await showResult({ freshnessExpiresAt: undefined, ...projected })

    expect(view().headline).toBe('10 days')
    expect(view().offer).not.toBeNull()

    advance(SERVING_MS)
    expectSuppressed()
  })

  it('keeps a distant upcoming date from a valid prior-day retrieval, then expires it', async () => {
    const snapshot = fictionalSnapshot('2026-03-10T01:00:00.000Z', { openDate: '2026-06-01', lastFileDate: '2026-06-30' })
    const projected = windowModuleOver(snapshot).getFreeCheckAppealWindowStatus(TOWNSHIP, new Date(NOW))
    expect(projected.status).toBe('upcoming')
    await showResult({ freshnessExpiresAt: undefined, ...projected })

    expect(view().strip.textContent).toContain('Opens Jun 1, 2026')
    expect(view().provenance).not.toBeNull()

    advance(SERVING_MS)
    expectSuppressed()
  })
})

describe('freshness at load', () => {
  it.each<[string, unknown]>([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['unparseable', 'soon'],
    ['a number', Date.parse(NOW) + SERVING_MS],
    ['a date without a time', '2026-03-11'],
    ['a time without a zone', '2026-03-10T23:00:00'],
    ['an impossible calendar day', '2026-06-31T12:00:00.000Z'],
    ['already past', '2026-03-10T16:59:59.999Z'],
    ['exactly now', NOW],
  ])('fails closed when the expiry is %s', async (_label, freshnessExpiresAt) => {
    await showResult({ freshnessExpiresAt })
    expectSuppressed()
    expect(view().headline).toBe('No verified date')
  })

  it('refuses an open window retrieved on the previous Chicago day', async () => {
    setClock('2026-03-10T05:05:00.000Z')
    await showResult({ retrievedAt: '2026-03-10T04:55:00.000Z', freshnessExpiresAt: '2026-03-10T05:10:00.000Z' })
    expectSuppressed()
  })

  it.each(['2026-06-31', '2026-02-29', '2026-13-01', '2026-3-20', '2026-03-20T00:00:00Z', 'March 20'])(
    'refuses the invalid closing date %s',
    async (closeDate) => {
      setClock('2026-02-10T18:00:00.000Z')
      await showResult({ closeDate })
      expectSuppressed()
    },
  )

  it('refuses an impossible opening date', async () => {
    await showResult({ status: 'upcoming', openDate: '2026-06-31', closeDate: null, allowCheckout: false })
    expectSuppressed()
  })
})

describe('a page left open', () => {
  it.each([false, true])('expires by timer exactly at the canonical expiry and keeps everything else (neutral=%s)', async neutral => {
    await showResult({}, neutral)
    const price = () => document.querySelector('#pricing .ot-pcompare-price-amount')?.textContent
    const requests = (global.fetch as unknown as jest.Mock).mock.calls.length
    expect(view().offer?.textContent).toBe(neutral ? `${NEUTRAL_REPORT_NAME} ${NEUTRAL_REPORT_PRICE}` : 'DIY Appeal Packet $69')
    expect(price()).toBe('$69')

    advance(SERVING_MS - 1)
    expectDated()
    expect(view().offer).not.toBeNull()
    advance(1)
    expectSuppressed()

    const { panel } = view()
    expect(panel.textContent).toContain('We are not offering a filing package from this check.')
    expect(panel.textContent).toContain(CC_02)
    expect(panel.textContent).toContain(CC_03)
    expect(panel.textContent).toContain('$30,000')
    expect(price()).toBe('$69')
    expect(document.querySelector('#pricing')?.textContent).toContain(neutral ? NEUTRAL_REPORT_LIMITS : CC_10)
    expect(global.fetch).toHaveBeenCalledTimes(requests)
  })

  const resumeEvents: [string, () => void][] = [
    ['focus', () => { window.dispatchEvent(new Event('focus')) }],
    ['visibility resume', () => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })) }],
    ['pageshow', () => { window.dispatchEvent(new Event('pageshow')) }],
  ]

  // Moving the system clock does not run timers, as in a suspended tab.
  it.each(resumeEvents)('rechecks the expiry on %s when timers were delayed', async (_label, resume) => {
    await showResult()
    const requests = (global.fetch as unknown as jest.Mock).mock.calls.length
    setClock('2026-03-10T17:16:00.000Z')
    expectDated()

    act(resume)
    expectSuppressed()
    expect(global.fetch).toHaveBeenCalledTimes(requests)
  })

  it.each(resumeEvents)('rechecks the Chicago day on %s before the expiry', async (_label, resume) => {
    setClock('2026-03-11T04:55:00.000Z')
    await showResult()
    setClock('2026-03-11T05:01:00.000Z')
    expectDated()

    act(resume)
    expectSuppressed()
  })

  it.each(resumeEvents)('leaves a still-fresh window alone on %s', async (_label, resume) => {
    await showResult()
    setClock('2026-03-10T17:05:00.000Z')
    act(resume)
    expectDated()
    expect(view().headline).toBe('10 days')
    expect(view().offer).not.toBeNull()
  })

  it('does not bring a stale window back after the clock is rolled back', async () => {
    await showResult()
    advance(SERVING_MS)
    expectSuppressed()

    setClock('2026-03-10T17:01:00.000Z')
    for (const [, resume] of resumeEvents) act(resume)
    advance(MINUTE)
    expectSuppressed()
  })

  it('shows a new fresh check after an earlier one went stale', async () => {
    await showResult()
    advance(SERVING_MS)
    expectSuppressed()

    fireEvent.click(screen.getByRole('button', { name: /check another/i }))
    await runCheck()
    expectDated()
    expect(view().headline).toBe('10 days')

    advance(SERVING_MS)
    expectSuppressed()
  })
})

describe('cleanup', () => {
  it('leaves no expiry timer behind on unmount', async () => {
    const timersFor = async (windowOverrides: Record<string, unknown>) => {
      jest.clearAllTimers()
      const page = await showResult(windowOverrides)
      const mounted = jest.getTimerCount()
      page.unmount()
      return { mounted, left: jest.getTimerCount() }
    }

    const idle = await timersFor(NO_WINDOW)
    const live = await timersFor({})

    expect(live.mounted).toBeGreaterThan(idle.mounted)
    expect(live.left).toBe(idle.left)
  })

  it('removes every resume listener on unmount', async () => {
    const added = [jest.spyOn(window, 'addEventListener'), jest.spyOn(document, 'addEventListener')]
    const removed = [jest.spyOn(window, 'removeEventListener'), jest.spyOn(document, 'removeEventListener')]
    const resumeTypes = ['focus', 'visibilitychange', 'pageshow']
    const registrations = (spies: unknown[]) =>
      spies
        .flatMap((spy) => (spy as jest.Mock).mock.calls as [string, unknown][])
        .filter(([type]) => resumeTypes.includes(type))
        .map(([type, listener]) => ({ type, listener }))

    const page = await showResult()
    const registered = registrations(added)
    expect(new Set(registered.map(({ type }) => type))).toEqual(new Set(resumeTypes))

    page.unmount()
    const released = registrations(removed)
    for (const { type, listener } of registered) {
      expect(released.some((entry) => entry.type === type && entry.listener === listener)).toBe(true)
    }
  })
})

// A process reads its time zone once, so each zone gets its own Jest process.
if (!CHILD_ZONE) {
  describe('visitor time zones', () => {
    it.each(['UTC', 'America/Chicago', 'Asia/Tokyo', 'Pacific/Honolulu', 'Pacific/Kiritimati'])(
      'meets the county clock contract in a fresh %s process',
      (zone) => {
        const child = spawnSync(
          process.execPath,
          [
            require.resolve('jest/bin/jest'),
            '--runInBand',
            '--ci',
            '--coverage=false',
            '-t',
            CONTRACT_SUITE,
            '--runTestsByPath',
            __filename,
          ],
          {
            cwd: process.cwd(),
            encoding: 'utf8',
            timeout: 150_000,
            maxBuffer: 32 * 1024 * 1024,
            env: { ...process.env, TZ: zone, OT_CLOCK_CHILD_ZONE: zone, FORCE_COLOR: '0' },
          },
        )
        const output = `${child.error ?? ''}${child.stdout ?? ''}${child.stderr ?? ''}`

        expect({ status: child.status, output: child.status === 0 ? '' : output.slice(-4000) }).toEqual({ status: 0, output: '' })
        // An empty selection also exits 0, so require that tests really ran.
        expect(output).toMatch(/Tests:.*\d+ passed/)
      },
      180_000,
    )
  })
}
