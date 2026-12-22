/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 *
 * A window date or countdown is shown only beside its official source and
 * retrieval time, in the canonical CC-08 words.
 *
 * The homepage is driven through its real form with a stubbed route response.
 * Window views come from the real public functions. The only seam is the
 * committed snapshot JSON, replaced by a declared FICTIONAL snapshot. The route
 * handler itself is not executed here, and nothing contacts the county.
 */
import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import HomePage from '@/components/ot-design/HomePage'
import { CC_02, cc08 } from '@/lib/copy/canonical'
import { RESOLUTION_SOURCE, townshipKeyFromName, type TownshipResolution } from '@/lib/deadlines/township-resolution'
import { getFreeCheckAppealWindowStatus } from '@/lib/free-check-appeal-window'
import { canonicalFreeCheckOutcome } from '@/lib/free-check-outcome-contract'

const SOURCE = 'https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines'
const SOURCE_NAME = 'Cook County Assessor'
const TOWNSHIP = 'Lake View'
const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
/** ICU may separate the time and AM/PM with a narrow no-break space. */
const plainSpaces = (text: string | null | undefined) => (text ?? '').replace(/\s/g, ' ')

async function resultPanel(windowOverrides: Record<string, unknown>) {
  const data = {
    success: true,
    disclosure: CC_02,
    outcome: canonicalFreeCheckOutcome('insufficient_evidence', 'no_comparable_level'),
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
      closeDate: '2099-12-31',
      pendingReason: null,
      showDates: true,
      allowCheckout: false,
      showCountdown: true,
      freshnessExpiresAt: hoursFromNow(0.25),
      ...windowOverrides,
    },
    source: 'Cook County Open Data',
  }
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => data }) as unknown as typeof fetch
  render(<HomePage />)
  fireEvent.change(screen.getAllByPlaceholderText('123 S Sample Ave, La Grange IL')[1], {
    target: { value: '1 Fictional Fixture Way, Chicago IL 60600' },
  })
  fireEvent.click(screen.getByRole('button', { name: /check my assessment/i }))
  await waitFor(() => expect(document.querySelector('.ot-check-result')).not.toBeNull())
  const panel = document.querySelector('.ot-check-result') as HTMLElement
  const provenance = panel.querySelector('[data-testid="township-deadline-provenance"]') as HTMLElement | null
  return {
    panel,
    strip: panel.querySelector('.ot-deadline') as HTMLElement,
    provenance,
    canonical: provenance?.querySelector('[data-testid="township-deadline-cc08"]') as HTMLElement | null | undefined,
    time: provenance?.querySelector('time') as HTMLElement | null | undefined,
  }
}

type WindowModule = typeof import('@/lib/free-check-appeal-window')
type FixtureOptions = { synthetic?: boolean; openDate?: string; lastFileDate?: string }

/** FICTIONAL calendar data. Nothing here was retrieved from the county. */
function fictionalSnapshot(
  retrievedAt: string,
  { synthetic = false, openDate = '2020-01-01', lastFileDate = '2099-12-31' }: FixtureOptions = {},
) {
  return {
    schemaVersion: 1,
    synthetic,
    sources: {
      bor: null,
      assessor: {
        authority: 'cook_county_assessor',
        sourceUrl: SOURCE,
        finalUrl: SOURCE,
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

/** Noon in Chicago, so every fixture below is a same-day, unexpired retrieval. */
const FIXTURE_NOW = new Date('2026-01-02T18:00:00.000Z')

afterEach(() => {
  jest.useRealTimers()
})

beforeEach(() => {
  // Only the date is frozen. Real timers keep waitFor and React scheduling as they were.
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
  Object.defineProperty(window, 'scrollTo', { value: jest.fn(), writable: true, configurable: true })
})

describe('free-check window view carries the projection provenance', () => {
  it('copies the exact source and retrieval instant for both public entry points', () => {
    const now = new Date()
    const retrievedAt = now.toISOString()
    const windows = windowModuleOver(fictionalSnapshot(retrievedAt))
    const shared = {
      township: TOWNSHIP,
      status: 'open',
      openDate: '2020-01-01',
      closeDate: '2099-12-31',
      pendingReason: null,
      showDates: true,
      sourceUrl: SOURCE,
      retrievedAt,
    }

    // Existing capabilities, unchanged: a name alone never opens checkout.
    expect(windows.getFreeCheckAppealWindowStatus(TOWNSHIP, now)).toMatchObject({
      ...shared,
      allowCheckout: false,
      showCountdown: false,
      allowDeadlineCta: false,
    })
    // The projection's window capability, not a signed eligibility policy.
    expect(windows.appealWindowForIdentity(identity(now), now)).toMatchObject({
      ...shared,
      allowCheckout: true,
      showCountdown: true,
      allowDeadlineCta: true,
    })
  })

  it.each<[string, (now: Date) => unknown, string]>([
    ['a stale source', (now) => fictionalSnapshot(new Date(now.getTime() - 48 * 3_600_000).toISOString()), 'source_stale'],
    ['a synthetic source', (now) => fictionalSnapshot(now.toISOString(), { synthetic: true }), 'synthetic_source'],
  ])('returns null provenance and no dates for %s', (_label, snapshot, pendingReason) => {
    const now = new Date()
    const windows = windowModuleOver(snapshot(now))
    const unavailable = {
      status: 'unknown',
      openDate: null,
      closeDate: null,
      sourceUrl: null,
      retrievedAt: null,
      pendingReason,
      showDates: false,
      allowCheckout: false,
    }

    expect(windows.getFreeCheckAppealWindowStatus(TOWNSHIP, now)).toMatchObject(unavailable)
    expect(windows.appealWindowForIdentity(identity(now), now)).toMatchObject(unavailable)
  })

  it('returns null provenance when no township was resolved', () => {
    const now = new Date()
    const windows = windowModuleOver(fictionalSnapshot(now.toISOString()))
    const unresolved = { sourceUrl: null, retrievedAt: null, pendingReason: 'township_unresolved', allowCheckout: false }

    expect(windows.getFreeCheckAppealWindowStatus(null, now)).toMatchObject(unresolved)
    expect(windows.appealWindowForIdentity(null, now)).toMatchObject(unresolved)
  })
})

describe('informational window view rendered by the homepage', () => {
  // This tier never permits a countdown. That is asserted in ot-clock.test.tsx.
  it('keeps the open date, source and retrieval instant intact', async () => {
    const now = new Date()
    const view = windowModuleOver(fictionalSnapshot(now.toISOString())).getFreeCheckAppealWindowStatus(TOWNSHIP, now)

    const { strip, provenance, time } = await resultPanel({ ...view })

    expect(strip.textContent).toContain('Lake View window closes Dec 31, 2099')
    expect(provenance?.querySelector('a')?.getAttribute('href')).toBe(SOURCE)
    expect(time?.getAttribute('datetime')).toBe(now.toISOString())
  })

  it('shows an upcoming window with its provenance', async () => {
    const now = new Date()
    const snapshot = fictionalSnapshot(now.toISOString(), { openDate: '2099-11-01' })
    const view = windowModuleOver(snapshot).getFreeCheckAppealWindowStatus(TOWNSHIP, now)
    expect(view.status).toBe('upcoming')

    const { strip, time } = await resultPanel({ ...view })

    expect(strip.textContent).toContain('Not open yet')
    expect(strip.textContent).toContain('Opens Nov 1, 2099')
    expect(time?.getAttribute('datetime')).toBe(now.toISOString())
  })

  it('shows a closed window without a date or a CC-08 claim', async () => {
    const now = new Date()
    const snapshot = fictionalSnapshot(now.toISOString(), { lastFileDate: '2020-02-01' })
    const view = windowModuleOver(snapshot).getFreeCheckAppealWindowStatus(TOWNSHIP, now)
    expect(view.status).toBe('closed')

    const { strip, provenance } = await resultPanel({ ...view })

    expect(strip.textContent).toContain('Appeal window closed')
    expect(strip.textContent).not.toContain('2020')
    expect(provenance).toBeNull()
  })

  it('stays unavailable over the actual committed snapshot', async () => {
    const view = getFreeCheckAppealWindowStatus(TOWNSHIP)
    expect(view).toMatchObject({
      status: 'unknown',
      openDate: null,
      closeDate: null,
      pendingReason: 'synthetic_source',
      showDates: false,
      sourceUrl: null,
      retrievedAt: null,
    })

    const { panel, strip, provenance } = await resultPanel({ ...view })

    expect(strip.textContent).toContain('No verified date')
    expect(strip.textContent).toContain('County calendar')
    expect(panel.textContent).not.toContain('Deadline shown as published by')
    expect(provenance).toBeNull()
  })
})

describe('homepage township deadline provenance', () => {
  it('shows the date and countdown with CC-08, the source link and the exact retrieval instant', async () => {
    const retrievedAt = hoursFromNow(-1)
    const { strip, provenance, canonical, time } = await resultPanel({ sourceUrl: SOURCE, retrievedAt, showCountdown: true })

    expect(strip.textContent).toContain('Lake View window closes Dec 31, 2099')
    expect(strip.textContent).toContain('until close')
    expect(provenance?.querySelector('a')?.getAttribute('href')).toBe(SOURCE)
    expect(time?.getAttribute('datetime')).toBe(retrievedAt)
    expect(time?.textContent).toBeTruthy()
    expect(canonical?.textContent).toBe(cc08({ source: SOURCE_NAME, timestamp: time?.textContent ?? '' }))
  })

  it('renders the canonical CC-08 sentence literally, in county time', async () => {
    const { canonical, time } = await resultPanel({ sourceUrl: SOURCE, retrievedAt: '2026-01-02T15:04:05.000Z' })

    expect(plainSpaces(canonical?.textContent)).toBe(
      'Deadline shown as published by Cook County Assessor and retrieved Jan 2, 2026, 9:04 AM CST. Confirm your filing deadline with the county before you file.',
    )
    expect(time?.getAttribute('datetime')).toBe('2026-01-02T15:04:05.000Z')
  })

  it('retains an offset timestamp and a source query string byte for byte', async () => {
    const sourceUrl = `${SOURCE}?fixture=1`
    const retrievedAt = '2026-01-02T09:04:05-06:00'
    const { provenance, time } = await resultPanel({ sourceUrl, retrievedAt })

    expect(provenance?.querySelector('a')?.getAttribute('href')).toBe(sourceUrl)
    expect(time?.getAttribute('datetime')).toBe(retrievedAt)
  })

  it.each<[string, () => Record<string, unknown>]>([
    ['no provenance', () => ({})],
    ['null provenance', () => ({ sourceUrl: null, retrievedAt: null })],
    ['no source', () => ({ retrievedAt: hoursFromNow(-1) })],
    ['no retrieval time', () => ({ sourceUrl: SOURCE })],
    ['a non-string source', () => ({ sourceUrl: 42, retrievedAt: hoursFromNow(-1) })],
    ['an unparseable source', () => ({ sourceUrl: 'county calendar', retrievedAt: hoursFromNow(-1) })],
    ['an insecure source', () => ({ sourceUrl: SOURCE.replace('https:', 'http:'), retrievedAt: hoursFromNow(-1) })],
    ['a lookalike host', () => ({ sourceUrl: 'https://www.cookcountyassessoril.gov.example/calendar', retrievedAt: hoursFromNow(-1) })],
    ['a source with credentials', () => ({ sourceUrl: SOURCE.replace('https://', 'https://user:pass@'), retrievedAt: hoursFromNow(-1) })],
    ['a source on another port', () => ({ sourceUrl: SOURCE.replace('.gov/', '.gov:8443/'), retrievedAt: hoursFromNow(-1) })],
    ['a non-string retrieval time', () => ({ sourceUrl: SOURCE, retrievedAt: Date.now() })],
    ['an unparseable retrieval time', () => ({ sourceUrl: SOURCE, retrievedAt: 'recently' })],
    ['a date without an instant', () => ({ sourceUrl: SOURCE, retrievedAt: '2026-01-02' })],
    ['a time without a zone', () => ({ sourceUrl: SOURCE, retrievedAt: '2026-01-02T15:04:05' })],
    ['an impossible calendar day', () => ({ sourceUrl: SOURCE, retrievedAt: '2025-02-31T15:04:05Z' })],
    ['a future retrieval time', () => ({ sourceUrl: SOURCE, retrievedAt: hoursFromNow(24) })],
    ['showDates false', () => ({ sourceUrl: SOURCE, retrievedAt: hoursFromNow(-1), showDates: false })],
    ['showDates missing', () => ({ sourceUrl: SOURCE, retrievedAt: hoursFromNow(-1), showDates: undefined })],
    ['a pending reason', () => ({ sourceUrl: SOURCE, retrievedAt: hoursFromNow(-1), pendingReason: 'source_stale' })],
  ])('suppresses the date and countdown with %s', async (_label, overrides) => {
    const { panel, strip, provenance } = await resultPanel(overrides())

    expect(strip.textContent).toContain('No verified date')
    expect(strip.textContent).toContain('County calendar')
    expect(strip.textContent).not.toContain('until close')
    expect(panel.textContent).not.toContain('2099')
    expect(panel.textContent).not.toContain('Deadline shown as published by')
    expect(provenance).toBeNull()
  })

  it.each<[string, () => Record<string, unknown>]>([
    ['provenance is missing', () => ({})],
    ['showDates is false', () => ({ sourceUrl: SOURCE, retrievedAt: hoursFromNow(-1), showDates: false })],
    ['a pending reason is present', () => ({ sourceUrl: SOURCE, retrievedAt: hoursFromNow(-1), pendingReason: 'source_stale' })],
  ])('suppresses upcoming dates when %s', async (_label, overrides) => {
    const { strip, provenance } = await resultPanel({ status: 'upcoming', openDate: '2099-11-01', ...overrides() })

    expect(strip.textContent).toContain('Not open yet')
    expect(strip.textContent).toContain('Opening date not verified')
    expect(strip.textContent).toContain('County calendar')
    expect(strip.textContent).not.toContain('2099')
    expect(provenance).toBeNull()
  })

  it('shows an upcoming opening date with CC-08 when its provenance is valid', async () => {
    const { strip, canonical, time } = await resultPanel({
      status: 'upcoming',
      openDate: '2099-11-01',
      closeDate: null,
      sourceUrl: SOURCE,
      retrievedAt: hoursFromNow(-1),
    })

    expect(strip.textContent).toContain('Opens Nov 1, 2099')
    expect(canonical?.textContent).toBe(cc08({ source: SOURCE_NAME, timestamp: time?.textContent ?? '' }))
  })

  it.each<[string, Record<string, unknown>, string]>([
    ['an upcoming window has no dates', { status: 'upcoming', openDate: null, closeDate: null }, 'Opening date not published'],
    ['a closed window shows none', { status: 'closed', closeDate: '2026-01-15' }, 'Appeal window closed'],
    ['the status is unknown', { status: 'unknown' }, 'No verified date'],
  ])('does not claim a deadline is shown when %s', async (_label, overrides, expected) => {
    const { panel, strip, provenance } = await resultPanel({
      sourceUrl: SOURCE,
      retrievedAt: hoursFromNow(-1),
      ...overrides,
    })

    expect(strip.textContent).toContain(expected)
    expect(strip.textContent).toContain('County calendar')
    expect(strip.textContent).not.toMatch(/Jan 15, 2026|2099/)
    expect(panel.textContent).not.toContain('Deadline shown as published by')
    expect(provenance).toBeNull()
  })
})
