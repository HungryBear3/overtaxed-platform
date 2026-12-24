/** @jest-environment jsdom */
import React from 'react'
import { render, fireEvent, act, cleanup } from '@testing-library/react'
import { FreeCheckResult } from '@/components/check/FreeCheckResult'
import { FreeCheckForm } from '@/components/check/FreeCheckForm'
import HomePage from '@/components/ot-design/HomePage'
import { analytics } from '@/lib/analytics/events'
import { CC_02, CC_05 } from '@/lib/copy/canonical'
import { NEUTRAL_REPORT_NAME, NEUTRAL_REPORT_PRICE } from '@/lib/copy/neutral-report'
import { freeComparisonBrief } from '@/lib/free-check-comparison-contract'
import {
  METRIC, OPEN_WINDOW as UNSOURCED_WINDOW, OTHER_PIN, SUBJECT_PIN, numericResult, outcomeFor, shortfallResult, supportiveResult, withSubject,
} from './fixtures'

/** Noon in Chicago, inside the synthetic window. */
const FIXTURE_NOW = '2026-12-22T18:00:00.000Z'
/** The shared synthetic window plus the provenance and freshness the homepage requires. */
const OPEN_WINDOW = {
  ...UNSOURCED_WINDOW,
  sourceUrl: 'https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines',
  retrievedAt: '2026-12-22T17:55:00.000Z',
  freshnessExpiresAt: '2026-12-22T18:15:00.000Z',
}

const brief = freeComparisonBrief(METRIC as any)
let completed: jest.SpyInstance

beforeEach(() => {
  // Only Date is frozen. Real timers keep flush, FileReader and React scheduling as they were.
  jest.useFakeTimers({
    now: new Date(FIXTURE_NOW),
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
  completed = jest.spyOn(analytics as any, 'freeCheckCompleted').mockImplementation(() => undefined)
  jest.spyOn(analytics as any, 'freeCheckStarted').mockImplementation(() => undefined)
  ;(window as any).scrollTo = jest.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: jest.fn(() => 'blob:synthetic') })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: jest.fn() })
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
})
afterEach(() => {
  cleanup()
  jest.useRealTimers()
  jest.restoreAllMocks()
  delete (globalThis as any).fetch
})

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ')
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data })
function deferred() {
  let resolve!: (v: unknown) => void
  let reject!: (e: unknown) => void
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
async function flush() {
  await act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) })
}
function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}
const keep = (scope: Element) => scope.querySelector('section[aria-label="Keep your free check"]')
async function savedText(scope: Element) {
  const section = keep(scope)
  expect(section).not.toBeNull()
  const button = Array.from(section!.querySelectorAll('button')).find((b) => /^Save /.test(b.textContent || ''))!
  ;(URL.createObjectURL as jest.Mock).mockClear()
  fireEvent.click(button)
  expect((URL.createObjectURL as jest.Mock).mock.calls.length).toBe(1)
  return readBlob((URL.createObjectURL as jest.Mock).mock.calls[0][0])
}

async function heroSubmit(data: unknown, pin?: string) {
  const fetchMock = jest.fn(async () => ok(data))
  ;(globalThis as any).fetch = fetchMock
  const view = render(<HomePage neutralReport />)
  const hero = view.container.querySelector('#hero-check') as HTMLElement
  let form = hero.querySelector('form.ot-check-card') as HTMLFormElement
  if (pin) {
    fireEvent.click(form.querySelector('.ot-pin-link')!)
    form = hero.querySelector('form.ot-check-card') as HTMLFormElement
    fireEvent.change(form.querySelector('input[inputmode="numeric"]')!, { target: { value: pin } })
  } else {
    fireEvent.change(form.querySelector('input[type="text"]')!, { target: { value: '100 Test St' } })
  }
  fireEvent.submit(form)
  await flush()
  return { ...view, hero, fetchMock }
}

function expectNumericCard(scope: HTMLElement) {
  const card = scope.querySelector('[data-records-first="numeric"]') as HTMLElement
  expect(card).not.toBeNull()
  const rows = Array.from(card.querySelectorAll('[data-testid="records-first-records"] p')).map((p) => p.textContent)
  expect(rows).toEqual([brief.subject, brief.median, brief.difference, brief.subjectTotal])
  expect(Array.from(scope.querySelectorAll('p')).some((p) => p.textContent === CC_02)).toBe(true)
  const all = text(scope)
  const order = [CC_02, brief.subject, brief.median, 'What these records cannot tell us', brief.adequacy, 'What this check concludes']
    .map((s) => all.indexOf(s))
  order.forEach((at, k) => {
    expect(at).toBeGreaterThanOrEqual(0)
    if (k > 0) expect(at).toBeGreaterThan(order[k - 1])
  })
  const conclusion = card.querySelector('[data-testid="records-first-conclusion"] p') as HTMLElement
  expect(conclusion.textContent).toBe(CC_05)
  const lead = card.querySelector('[data-testid="records-first-records"] p') as HTMLElement
  expect(parseFloat(lead.style.fontSize) > parseFloat(conclusion.style.fontSize)).toBe(true)
  expect(Number(lead.style.fontWeight) > Number(conclusion.style.fontWeight)).toBe(true)
  for (const p of Array.from(card.querySelectorAll('[data-testid="records-first-limits"] p')) as HTMLElement[]) {
    expect(parseFloat(p.style.fontSize) < parseFloat(lead.style.fontSize)).toBe(true)
  }
  expect(scope.querySelector('[data-testid="free-comparison-no-conclusion"]')).toBeNull()
  expect(all.split(CC_05).length - 1).toBe(1)
}

function expectShortfallCard(scope: HTMLElement) {
  const card = scope.querySelector('[data-records-first="shortfall"]')
  expect(card).not.toBeNull()
  expect(text(card).includes('Fewer than 3 properties met the comparison rules')).toBe(true)
  expect(text(card!.querySelector('[data-testid="records-first-conclusion"] p'))).toBe(CC_05)
  const all = text(scope)
  expect(all.indexOf(CC_02) >= 0 && all.indexOf(CC_02) < all.indexOf('Fewer than 3')).toBe(true)
}

describe('records-first card on both surfaces', () => {
  test('/check numeric: CC-02, prominent rows, limits, then lower-weight CC-05; save carries figures', async () => {
    const { container } = render(<FreeCheckResult neutralReport result={numericResult()} />)
    expectNumericCard(container)
    const saved = await savedText(container)
    expect(saved.includes(brief.subject) && saved.includes(brief.median)).toBe(true)
    expect(saved.includes('Fewer than 3')).toBe(false)
  })
  test('homepage numeric: same order and emphasis', async () => {
    const { hero } = await heroSubmit(numericResult())
    expectNumericCard(hero)
    expect(completed).toHaveBeenCalledTimes(1)
  })
  test('/check proven shortfall: card and device save state fewer than 3', async () => {
    const { container } = render(<FreeCheckResult neutralReport result={shortfallResult()} />)
    expectShortfallCard(container)
    expect((await savedText(container)).includes('Fewer than 3 properties met the comparison rules.')).toBe(true)
  })
  test('homepage proven shortfall: card and device save state fewer than 3', async () => {
    const { hero } = await heroSubmit(shortfallResult())
    expectShortfallCard(hero)
    expect((await savedText(hero)).includes('Fewer than 3 properties met the comparison rules.')).toBe(true)
  })
})

const DISTRUST: Array<[string, () => any]> = [
  ['untrusted outcome', () => shortfallResult({ outcome: { ...outcomeFor('insufficient_evidence', 'no_comparables'), allowCheckout: true } })],
  ['disclosure drift', () => shortfallResult({ disclosure: CC_02 + ' ' })],
  ['invalid metric', () => shortfallResult({ sharedMetric: { ...METRIC, version: 'ot-shared-metric/v0' } })],
  ['unknown reason', () => shortfallResult({ outcome: { ...outcomeFor('insufficient_evidence', 'no_comparables'), reason: 'mystery' } })],
  ['unsupported reason', () => shortfallResult({ outcome: outcomeFor('insufficient_evidence', 'eligibility_policy_unsigned') })],
  ['legacy payload without disclosure', () => shortfallResult({ disclosure: undefined })],
]

describe.each(DISTRUST)('never infers a shortfall: %s', (_label, make) => {
  test('/check fallback and device save', async () => {
    const { container } = render(<FreeCheckResult neutralReport result={make()} />)
    expect(container.querySelector('[data-testid="records-first"]')).toBeNull()
    expect(container.querySelector('[data-testid="free-comparison-unavailable"]')).not.toBeNull()
    expect(text(container).includes('Fewer than 3')).toBe(false)
    const saved = await savedText(container)
    expect(saved.includes('Comparison unavailable.')).toBe(true)
    expect(saved.includes('Fewer than 3')).toBe(false)
  })
  test('homepage fallback and device save', async () => {
    const { hero } = await heroSubmit(make())
    expect(hero.querySelector('[data-testid="records-first"]')).toBeNull()
    expect(text(hero).includes('Fewer than 3')).toBe(false)
    const saved = await savedText(hero)
    expect(saved.includes('Comparison unavailable.')).toBe(true)
    expect(saved.includes('Fewer than 3')).toBe(false)
  })
})

test('/check missing subject assessment never claims a shortfall', () => {
  const { container } = render(<FreeCheckResult neutralReport result={shortfallResult({ noAssessedValue: true })} />)
  expect(text(container).includes('Fewer than 3')).toBe(false)
  expect(keep(container)).toBeNull()
})

describe('preview identity', () => {
  test.each([
    ['numeric preview flag', () => numericResult({ preview: true })],
    ['shortfall preview flag', () => shortfallResult({ preview: true })],
    ['numeric preview_noop mode', () => numericResult({ mode: 'preview_noop' })],
    ['shortfall preview_noop mode', () => shortfallResult({ mode: 'preview_noop' })],
  ])('/check real-source %s: sample identity, no records-first, no device save', (_l, make) => {
    const { container } = render(<FreeCheckResult neutralReport result={make()} />)
    expect(container.querySelector('[data-testid="free-check-sample-identity"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="records-first"]')).toBeNull()
    expect(keep(container)).toBeNull()
    expect(text(container).includes('Fewer than 3')).toBe(false)
  })
  test('homepage nested preview response is a labelled sample with no device save', async () => {
    const { hero } = await heroSubmit({ result: numericResult({ preview: true }) })
    expect(text(hero).includes('Sample data — not your submitted address')).toBe(true)
    expect(hero.querySelector('[data-testid="records-first"]')).toBeNull()
    expect(keep(hero)).toBeNull()
    expect(completed.mock.calls[0][0].preview).toBe(true)
  })
  test('/check form reports preview and exempts a labelled sample from the PIN identity check', async () => {
    ;(globalThis as any).fetch = jest.fn(async () => ok(withSubject(numericResult({ mode: 'preview_noop' }), { pin: OTHER_PIN })))
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'I have my PIN')!)
    fireEvent.change(container.querySelector('#pin')!, { target: { value: SUBJECT_PIN } })
    fireEvent.submit(container.querySelector('form')!)
    await flush()
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(completed.mock.calls[0][0].preview).toBe(true)
  })
})

describe('offer eligibility unchanged', () => {
  const offer = (scope: Element) => scope.querySelector('a[href="/checkout?plan=diy"]')
  test('/check positive and negative', () => {
    const yes = render(<FreeCheckResult neutralReport result={supportiveResult(OPEN_WINDOW)} />)
    expect(text(offer(yes.container))).toBe(`${NEUTRAL_REPORT_NAME} ${NEUTRAL_REPORT_PRICE}`)
    yes.unmount()
    const no = render(<FreeCheckResult neutralReport result={supportiveResult({ ...OPEN_WINDOW, allowCheckout: false })} />)
    expect(offer(no.container)).toBeNull()
  })
  test('homepage positive and negative', async () => {
    const yes = await heroSubmit(supportiveResult(OPEN_WINDOW))
    expect(text(offer(yes.hero))).toBe(`${NEUTRAL_REPORT_NAME} ${NEUTRAL_REPORT_PRICE}`)
    yes.unmount()
    const no = await heroSubmit(supportiveResult({ ...OPEN_WINDOW, allowCheckout: false }))
    // The window is otherwise valid and fresh, so allowCheckout alone withholds the offer.
    expect(no.hero.querySelector('[data-testid="township-deadline-provenance"]')).not.toBeNull()
    expect(offer(no.hero)).toBeNull()
  })
})

describe('stale and mismatched responses', () => {
  test('/check: delayed success and rejection after edit never land; the new request does', async () => {
    const a = deferred(), b = deferred(), c = deferred()
    const fetchMock = jest.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockReturnValueOnce(c.promise)
    ;(globalThis as any).fetch = fetchMock
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    const input = container.querySelector('#address')!
    const form = container.querySelector('form')!
    for (const value of ['100 Test St', '200 Other St', '300 Third St']) {
      fireEvent.change(input, { target: { value } })
      fireEvent.submit(form)
      await flush()
    }
    expect(fetchMock).toHaveBeenCalledTimes(3)
    a.resolve(ok(withSubject(numericResult(), { address: '100 Test St' })))
    b.reject(new Error('offline'))
    await flush()
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Assessment check error"]')).toBeNull()
    c.resolve(ok(withSubject(numericResult(), { address: '300 Third St' })))
    await flush()
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult.mock.calls[0][0].subject.address).toBe('300 Third St')
    expect(completed).toHaveBeenCalledTimes(1)
  })
  test('homepage hero: delayed success and rejection after edit never land; the new request does', async () => {
    const a = deferred(), b = deferred(), c = deferred()
    ;(globalThis as any).fetch = jest.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockReturnValueOnce(c.promise)
    const { container } = render(<HomePage neutralReport />)
    const hero = container.querySelector('#hero-check') as HTMLElement
    const form = hero.querySelector('form.ot-check-card') as HTMLFormElement
    const input = form.querySelector('input[type="text"]')!
    for (const value of ['100 Test St', '200 Other St', '300 Third St']) {
      fireEvent.change(input, { target: { value } })
      fireEvent.submit(form)
      await flush()
    }
    a.resolve(ok(withSubject(numericResult(), { address: '100 Test St' })))
    b.reject(new Error('offline'))
    await flush()
    expect(hero.querySelector('.ot-check-result')).toBeNull()
    expect(hero.querySelector('[role="alert"]')).toBeNull()
    expect(completed).not.toHaveBeenCalled()
    c.resolve(ok(withSubject(numericResult(), { address: '300 Third St' })))
    await flush()
    expect(text(hero.querySelector('.ot-check-result')).includes('300 Third St')).toBe(true)
    expect(completed).toHaveBeenCalledTimes(1)
  })
  test('homepage: sticky edit cancels the hero request; only the sticky result lands', async () => {
    const a = deferred(), b = deferred()
    ;(globalThis as any).fetch = jest.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    const { container } = render(<HomePage neutralReport />)
    const hero = container.querySelector('#hero-check') as HTMLElement
    const form = hero.querySelector('form.ot-check-card') as HTMLFormElement
    fireEvent.change(form.querySelector('input[type="text"]')!, { target: { value: '100 Test St' } })
    fireEvent.submit(form)
    await flush()
    const sticky = container.querySelector('input[aria-label="Property address"]') as HTMLInputElement
    fireEvent.change(sticky, { target: { value: '400 Sticky Ave' } })
    fireEvent.submit(sticky.closest('form')!)
    await flush()
    a.resolve(ok(withSubject(numericResult(), { address: '100 Test St' })))
    await flush()
    expect(hero.querySelector('.ot-check-result')).toBeNull()
    expect(completed).not.toHaveBeenCalled()
    b.resolve(ok(withSubject(numericResult(), { address: '400 Sticky Ave' })))
    await flush()
    expect(text(hero.querySelector('.ot-check-result')).includes('400 Sticky Ave')).toBe(true)
    expect(completed).toHaveBeenCalledTimes(1)
    expect(completed.mock.calls[0][0].surface).toBe('sticky_bar')
  })
  test('/check: subject PIN mismatching the submitted PIN is refused before onResult and analytics', async () => {
    ;(globalThis as any).fetch = jest.fn(async () => ok(withSubject(numericResult(), { pin: OTHER_PIN })))
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'I have my PIN')!)
    fireEvent.change(container.querySelector('#pin')!, { target: { value: SUBJECT_PIN } })
    fireEvent.submit(container.querySelector('form')!)
    await flush()
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(text(container.querySelector('[aria-label="Assessment check error"]')).includes('did not match')).toBe(true)
  })
  test('/check: matching submitted PIN (digits normalized) is accepted', async () => {
    ;(globalThis as any).fetch = jest.fn(async () => ok(withSubject(numericResult(), { pin: '16012160010000' })))
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'I have my PIN')!)
    fireEvent.change(container.querySelector('#pin')!, { target: { value: SUBJECT_PIN } })
    fireEvent.submit(container.querySelector('form')!)
    await flush()
    expect(onResult).toHaveBeenCalledTimes(1)
  })
  test('/check: selected ambiguous candidate PIN must match; request unchanged; list kept', async () => {
    const candidates = [
      { pin: '16-01-216-001-0000', address: '100 Test St', city: 'Chicago', zipCode: '60601', unit: '1' },
      { pin: '16-01-216-001-1001', address: '100 Test St', city: 'Chicago', zipCode: '60601', unit: '2' },
    ]
    const fetchMock = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ code: 'ADDRESS_AMBIGUOUS', candidates, candidateCount: 2 }) })
      .mockResolvedValueOnce(ok(numericResult()))
    ;(globalThis as any).fetch = fetchMock
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    fireEvent.change(container.querySelector('#address')!, { target: { value: '100 Test St' } })
    fireEvent.submit(container.querySelector('form')!)
    await flush()
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => text(b).includes('PIN 16-01-216-001-1001'))!)
    await flush()
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).selectedPin).toBe('16012160011001')
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(text(container).includes('PIN 16-01-216-001-1001')).toBe(true)
  })
  test('/check: address-only lookup has no expected PIN', async () => {
    ;(globalThis as any).fetch = jest.fn(async () => ok(withSubject(numericResult(), { pin: OTHER_PIN })))
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    fireEvent.change(container.querySelector('#address')!, { target: { value: '100 Test St' } })
    fireEvent.submit(container.querySelector('form')!)
    await flush()
    expect(onResult).toHaveBeenCalledTimes(1)
  })
  test('homepage hero: subject PIN mismatch is refused before result and analytics', async () => {
    const { hero } = await heroSubmit(withSubject(numericResult(), { pin: OTHER_PIN }), SUBJECT_PIN)
    expect(hero.querySelector('.ot-check-result')).toBeNull()
    expect(completed).not.toHaveBeenCalled()
    expect(text(hero.querySelector('[role="alert"]')).includes('did not match')).toBe(true)
  })
})
