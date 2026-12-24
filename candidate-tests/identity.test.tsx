/** @jest-environment jsdom */
import React from 'react'
import { render, fireEvent, act, cleanup } from '@testing-library/react'
import { FreeCheckResult } from '@/components/check/FreeCheckResult'
import { FreeCheckForm } from '@/components/check/FreeCheckForm'
import { MALFORMED_RESPONSE_TEXT, SUBJECT_PIN_MISMATCH_TEXT } from '@/components/check/useCheckRequest'
import HomePage from '@/components/ot-design/HomePage'
import { analytics } from '@/lib/analytics/events'
import { CC_02, CC_03, CC_05 } from '@/lib/copy/canonical'
import { NEUTRAL_REPORT_NAME, NEUTRAL_REPORT_PRICE } from '@/lib/copy/neutral-report'
import { freeComparisonBrief } from '@/lib/free-check-comparison-contract'
import { METRIC, OPEN_WINDOW as UNSOURCED_WINDOW, OTHER_PIN, SUBJECT_PIN, numericResult, supportiveResult, withSubject } from './fixtures'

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
const OFFER_TEXT = `${NEUTRAL_REPORT_NAME} ${NEUTRAL_REPORT_PRICE}`
const SELECTED_PIN = '16-01-216-001-1001'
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
const offer = (scope: Element) => scope.querySelector('a[href="/checkout?plan=diy"]')
const checkError = (scope: Element) => scope.querySelector('[aria-label="Assessment check error"]')
const buttonWithText = (scope: Element, match: (t: string) => boolean) =>
  Array.from(scope.querySelectorAll('button')).find((b) => match(b.textContent ?? '')) as HTMLButtonElement
const disclosureNodes = (scope: Element) => Array.from(scope.querySelectorAll('p')).filter((p) => p.textContent === CC_02)

async function checkSubmit(data: unknown, pin?: string) {
  const fetchMock = jest.fn(async (..._args: any[]) => ok(data))
  ;(globalThis as any).fetch = fetchMock
  const onResult = jest.fn()
  const view = render(<FreeCheckForm onResult={onResult} />)
  if (pin) {
    fireEvent.click(buttonWithText(view.container, (t) => t === 'I have my PIN'))
    fireEvent.change(view.container.querySelector('#pin')!, { target: { value: pin } })
  } else {
    fireEvent.change(view.container.querySelector('#address')!, { target: { value: '100 Test St' } })
  }
  fireEvent.submit(view.container.querySelector('form')!)
  await flush()
  return { ...view, onResult, fetchMock }
}

async function checkSelectCandidate(second: unknown) {
  const candidates = [
    { pin: SUBJECT_PIN, address: '100 Test St', city: 'Chicago', zipCode: '60601', unit: '1' },
    { pin: SELECTED_PIN, address: '100 Test St', city: 'Chicago', zipCode: '60601', unit: '2' },
  ]
  const fetchMock = jest.fn()
    .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ code: 'ADDRESS_AMBIGUOUS', candidates, candidateCount: 2 }) })
    .mockResolvedValueOnce(ok(second))
  ;(globalThis as any).fetch = fetchMock
  const onResult = jest.fn()
  const view = render(<FreeCheckForm onResult={onResult} />)
  fireEvent.change(view.container.querySelector('#address')!, { target: { value: '100 Test St' } })
  fireEvent.submit(view.container.querySelector('form')!)
  await flush()
  fireEvent.click(buttonWithText(view.container, (t) => t.includes(`PIN ${SELECTED_PIN}`)))
  await flush()
  return { ...view, onResult, fetchMock }
}

async function heroSubmit(data: unknown, pin?: string) {
  const fetchMock = jest.fn(async (..._args: any[]) => ok(data))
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

async function stickySubmit(data: unknown) {
  const fetchMock = jest.fn(async (..._args: any[]) => ok(data))
  ;(globalThis as any).fetch = fetchMock
  const view = render(<HomePage neutralReport />)
  const hero = view.container.querySelector('#hero-check') as HTMLElement
  const sticky = view.container.querySelector('input[aria-label="Property address"]') as HTMLInputElement
  fireEvent.change(sticky, { target: { value: '100 Test St' } })
  fireEvent.submit(sticky.closest('form')!)
  await flush()
  return { ...view, hero, fetchMock }
}

const MALFORMED: Array<[string, () => unknown, string | undefined]> = [
  ['nested-only success, explicit PIN', () => ({ result: numericResult() }), SUBJECT_PIN],
  ['nested-only success, address-only', () => ({ result: numericResult() }), undefined],
  ['flat wrong PIN + nested matching PIN', () => ({ ...withSubject(numericResult(), { pin: OTHER_PIN }), result: numericResult() }), SUBJECT_PIN],
  ['flat real + nested preview, explicit PIN', () => ({ ...numericResult(), result: numericResult({ preview: true }) }), SUBJECT_PIN],
  ['flat real + nested preview, address-only', () => ({ ...numericResult(), result: numericResult({ preview: true }) }), undefined],
  ['agreeing flat + nested (conservative), address-only', () => ({ ...numericResult(), result: numericResult() }), undefined],
  ['no flat subject, address-only', () => numericResult({ subject: null }), undefined],
  ['flat subject without address, explicit PIN', () => withSubject(numericResult(), { address: undefined }), SUBJECT_PIN],
  ['flat preview without subject, address-only', () => numericResult({ preview: true, subject: null }), undefined],
]

describe.each(MALFORMED)('/check refuses a malformed success before publication: %s', (_label, make, pin) => {
  test('no onResult, no completion analytics, malformed error shown', async () => {
    const { container, onResult } = await checkSubmit(make(), pin)
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(text(checkError(container))).toBe(MALFORMED_RESPONSE_TEXT)
  })
})

describe('/check flat identity', () => {
  test('flat wrong PIN is refused with the mismatch error', async () => {
    const { container, onResult } = await checkSubmit(withSubject(numericResult(), { pin: OTHER_PIN }), SUBJECT_PIN)
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(text(checkError(container))).toBe(SUBJECT_PIN_MISMATCH_TEXT)
  })
  test('positive control: flat success with normalized 14-digit PIN publishes the same payload once', async () => {
    const data = withSubject(numericResult(), { pin: '16012160010000' })
    const { container, onResult } = await checkSubmit(data, SUBJECT_PIN)
    expect(checkError(container)).toBeNull()
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult.mock.calls[0][0]).toBe(data)
    expect(completed).toHaveBeenCalledTimes(1)
    const event = completed.mock.calls[0][0]
    expect(event.surface).toBe('check_page')
    expect(event.outcome).toBe(data.outcome)
    expect(event.preview).toBe(false)
  })
  test('address-only flat success has no expected PIN and sends none', async () => {
    const data = withSubject(numericResult(), { pin: OTHER_PIN })
    const { container, onResult, fetchMock } = await checkSubmit(data)
    expect(checkError(container)).toBeNull()
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult.mock.calls[0][0]).toBe(data)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect('pin' in body).toBe(false)
    expect('selectedPin' in body).toBe(false)
    expect(completed).toHaveBeenCalledTimes(1)
  })
  test('labelled flat preview keeps its PIN exemption and is reported as preview', async () => {
    const { onResult } = await checkSubmit(withSubject(numericResult({ mode: 'preview_noop' }), { pin: OTHER_PIN }), SUBJECT_PIN)
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(completed.mock.calls[0][0].preview).toBe(true)
  })
  test('selected candidate: nested matching payload is refused as malformed', async () => {
    const { container, onResult, fetchMock } = await checkSelectCandidate({ result: withSubject(numericResult(), { pin: SELECTED_PIN }) })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).selectedPin).toBe('16012160011001')
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(text(checkError(container))).toBe(MALFORMED_RESPONSE_TEXT)
  })
  test('selected candidate: flat mismatching payload is refused and the list kept', async () => {
    const { container, onResult } = await checkSelectCandidate(numericResult())
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(text(checkError(container))).toBe(SUBJECT_PIN_MISMATCH_TEXT)
    expect(text(container).includes(`PIN ${SELECTED_PIN}`)).toBe(true)
  })
  test('selected candidate: flat matching payload is published once', async () => {
    const data = withSubject(numericResult(), { pin: SELECTED_PIN })
    const { onResult } = await checkSelectCandidate(data)
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult.mock.calls[0][0]).toBe(data)
    expect(completed).toHaveBeenCalledTimes(1)
  })
})

const PREVIEW_SUPPORTIVE: Array<[string, () => any]> = [
  ['preview flag', () => ({ ...supportiveResult(OPEN_WINDOW), preview: true })],
  ['preview_noop mode', () => ({ ...supportiveResult(OPEN_WINDOW), mode: 'preview_noop' })],
]

describe('/check offers', () => {
  test.each(PREVIEW_SUPPORTIVE)('supportive/open/allowCheckout %s renders a labelled sample with no offer', (_l, make) => {
    const { container } = render(<FreeCheckResult neutralReport result={make()} />)
    expect(container.querySelector('[data-testid="free-check-sample-identity"]')).not.toBeNull()
    expect(offer(container)).toBeNull()
    expect(text(container)).not.toContain(OFFER_TEXT)
  })
  test('preview published through the form never offers', async () => {
    const { onResult } = await checkSubmit({ ...supportiveResult(OPEN_WINDOW), preview: true }, SUBJECT_PIN)
    expect(onResult).toHaveBeenCalledTimes(1)
    const { container } = render(<FreeCheckResult neutralReport result={onResult.mock.calls[0][0]} />)
    expect(offer(container)).toBeNull()
  })
  test('positive control: genuine flat supportive/open result keeps the unchanged offer', async () => {
    const data = withSubject(supportiveResult(OPEN_WINDOW), { pin: '16012160010000' })
    const { onResult } = await checkSubmit(data, SUBJECT_PIN)
    expect(onResult).toHaveBeenCalledTimes(1)
    const { container } = render(<FreeCheckResult neutralReport result={onResult.mock.calls[0][0]} />)
    expect(NEUTRAL_REPORT_PRICE).toBe('$69')
    expect(text(offer(container))).toBe(OFFER_TEXT)
  })
  test('altered disclosure resolves to CC-05 with no offer and no wire disclosure', () => {
    const tampered = 'Tampered disclosure: this check guarantees a reduction.'
    const { container } = render(<FreeCheckResult neutralReport result={{ ...supportiveResult(OPEN_WINDOW), disclosure: tampered }} />)
    expect(offer(container)).toBeNull()
    expect(text(container)).toContain(CC_05)
    expect(text(container)).not.toContain(tampered)
    expect(disclosureNodes(container).length).toBe(1)
  })
})

const TAMPERED = 'Tampered disclosure: this check guarantees a reduction.'
const FIGURES = { avgComparableAssessedValue: 30000, equityRatio: 12.5, assessmentGap: 8700 }
const UNTRUSTED: Array<[string, () => any]> = [
  ['supportive/open, altered disclosure', () => ({ ...supportiveResult(OPEN_WINDOW), ...FIGURES, disclosure: TAMPERED })],
  ['supportive/open, trailing-space disclosure', () => ({ ...supportiveResult(OPEN_WINDOW), ...FIGURES, disclosure: CC_02 + ' ' })],
  ['supportive/open, missing disclosure', () => ({ ...supportiveResult(OPEN_WINDOW), ...FIGURES, disclosure: undefined })],
  ['supportive/open, null disclosure', () => ({ ...supportiveResult(OPEN_WINDOW), ...FIGURES, disclosure: null })],
  ['numeric, altered disclosure', () => numericResult({ ...FIGURES, disclosure: TAMPERED })],
  ['numeric, missing disclosure', () => numericResult({ ...FIGURES, disclosure: undefined })],
]
const FORBIDDEN = [brief.subject, brief.median, brief.subjectTotal, '$21.50', '$19.00', '38,700', '30,000', '12.5%', '8,700', 'Comparable PIN', TAMPERED]

const SURFACES: Array<[string, (data: unknown) => Promise<{ hero: HTMLElement }>]> = [
  ['hero', (data) => heroSubmit(data)],
  ['sticky', (data) => stickySubmit(data)],
]

describe.each(SURFACES)('homepage %s surface', (_surface, submit) => {
  test.each(UNTRUSTED)('%s: canonical CC-02/CC-05 fallback, no figures, no offer, neutral save', async (_l, make) => {
    const { hero } = await submit(make())
    const panel = hero.querySelector('.ot-check-result') as HTMLElement
    expect(panel).not.toBeNull()
    expect(disclosureNodes(panel).length).toBe(1)
    expect(text(panel.querySelector('.ot-result-savings-label'))).toBe(CC_05)
    expect(offer(panel)).toBeNull()
    expect(panel.querySelector('[data-testid="free-comparison-brief"]')).toBeNull()
    expect(panel.querySelector('[data-testid="records-first"]')).toBeNull()
    const shown = text(panel)
    for (const f of FORBIDDEN) expect(shown).not.toContain(f)
    expect(completed).toHaveBeenCalledTimes(1)
    expect(completed.mock.calls[0][0].outcome).toBeNull()
    const saved = await savedText(panel)
    expect(saved).toContain('Comparison unavailable.')
    for (const f of FORBIDDEN) expect(saved).not.toContain(f)
  })
  test('positive control: trusted supportive/open result keeps the unchanged offer', async () => {
    const { hero } = await submit(supportiveResult(OPEN_WINDOW))
    const panel = hero.querySelector('.ot-check-result') as HTMLElement
    expect(panel).not.toBeNull()
    expect(disclosureNodes(panel).length).toBe(1)
    expect(text(panel.querySelector('.ot-result-savings-label'))).toBe(CC_03)
    expect(NEUTRAL_REPORT_PRICE).toBe('$69')
    expect(text(offer(panel))).toBe(OFFER_TEXT)
    expect(completed).toHaveBeenCalledTimes(1)
    expect(completed.mock.calls[0][0].outcome).toEqual(supportiveResult(OPEN_WINDOW).outcome)
  })
  test.each<[string, unknown]>([
    ['has no source or freshness', UNSOURCED_WINDOW],
    ['has expired', { ...OPEN_WINDOW, freshnessExpiresAt: FIXTURE_NOW }],
    ['was retrieved on the previous Chicago day', { ...OPEN_WINDOW, retrievedAt: '2026-12-21T18:00:00.000Z' }],
  ])('negative control: trusted supportive/open result has no offer when its window %s', async (_l, window) => {
    const { hero } = await submit(supportiveResult(window))
    const panel = hero.querySelector('.ot-check-result') as HTMLElement
    expect(panel).not.toBeNull()
    expect(text(panel.querySelector('.ot-result-savings-label'))).toBe(CC_03)
    expect(panel.querySelector('[data-testid="township-deadline-provenance"]')).toBeNull()
    expect(offer(panel)).toBeNull()
  })
  test.each(PREVIEW_SUPPORTIVE)('supportive/open/allowCheckout %s is a labelled sample with no offer', async (_l, make) => {
    const { hero } = await submit(make())
    const panel = hero.querySelector('.ot-check-result') as HTMLElement
    expect(panel).not.toBeNull()
    expect(text(panel)).toContain('Sample data — not your submitted address')
    expect(offer(panel)).toBeNull()
    expect(text(panel)).not.toContain(OFFER_TEXT)
    expect(completed.mock.calls[0][0].preview).toBe(true)
  })
})

test('homepage hero: nested supportive preview remains a labelled sample with no offer', async () => {
  const { hero } = await heroSubmit({ preview: true, result: supportiveResult(OPEN_WINDOW) })
  const panel = hero.querySelector('.ot-check-result') as HTMLElement
  expect(panel).not.toBeNull()
  expect(offer(panel)).toBeNull()
  expect(completed.mock.calls[0][0].preview).toBe(true)
})

describe('late responses', () => {
  test('/check: a late malformed response from a superseded request never lands or unlocks the active request', async () => {
    const a = deferred(), b = deferred()
    const fetchMock = jest.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    ;(globalThis as any).fetch = fetchMock
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    const input = container.querySelector('#address')!
    const form = container.querySelector('form')!
    const submitButton = () => buttonWithText(container, (t) => t === 'Checking…' || t === 'Check my assessment')
    for (const value of ['100 Test St', '200 Other St']) {
      fireEvent.change(input, { target: { value } })
      fireEvent.submit(form)
      await flush()
    }
    expect(fetchMock).toHaveBeenCalledTimes(2)
    a.resolve(ok({ result: withSubject(numericResult(), { address: '100 Test St' }) }))
    await flush()
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(checkError(container)).toBeNull()
    expect(submitButton().textContent).toBe('Checking…')
    expect(submitButton().disabled).toBe(true)
    b.resolve(ok(withSubject(numericResult(), { address: '200 Other St' })))
    await flush()
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult.mock.calls[0][0].subject.address).toBe('200 Other St')
    expect(completed).toHaveBeenCalledTimes(1)
    expect(submitButton().disabled).toBe(false)
  })
  test('/check: late rejection after a mode switch is silent; the pending PIN request is refused when malformed', async () => {
    const a = deferred(), b = deferred()
    ;(globalThis as any).fetch = jest.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    const onResult = jest.fn()
    const { container } = render(<FreeCheckForm onResult={onResult} />)
    fireEvent.change(container.querySelector('#address')!, { target: { value: '100 Test St' } })
    fireEvent.submit(container.querySelector('form')!)
    await flush()
    fireEvent.click(buttonWithText(container, (t) => t === 'I have my PIN'))
    fireEvent.change(container.querySelector('#pin')!, { target: { value: SUBJECT_PIN } })
    fireEvent.submit(container.querySelector('form')!)
    await flush()
    a.reject(new Error('offline'))
    await flush()
    expect(checkError(container)).toBeNull()
    expect(buttonWithText(container, (t) => t === 'Checking…')).toBeDefined()
    b.resolve(ok({ ...withSubject(numericResult(), { pin: OTHER_PIN }), result: numericResult() }))
    await flush()
    expect(onResult).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
    expect(text(checkError(container))).toBe(MALFORMED_RESPONSE_TEXT)
  })
  test('homepage hero: late stale success is ignored, the active request stays locked, and its rejection lands', async () => {
    const a = deferred(), b = deferred()
    ;(globalThis as any).fetch = jest.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    const { container } = render(<HomePage neutralReport />)
    const hero = container.querySelector('#hero-check') as HTMLElement
    const form = hero.querySelector('form.ot-check-card') as HTMLFormElement
    const input = form.querySelector('input[type="text"]')!
    const heroButton = () => buttonWithText(form, (t) => t.includes('Pulling your records') || t.includes('Check my assessment'))
    for (const value of ['100 Test St', '200 Other St']) {
      fireEvent.change(input, { target: { value } })
      fireEvent.submit(form)
      await flush()
    }
    a.resolve(ok(supportiveResult(OPEN_WINDOW)))
    await flush()
    expect(hero.querySelector('.ot-check-result')).toBeNull()
    expect(hero.querySelector('[role="alert"]')).toBeNull()
    expect(completed).not.toHaveBeenCalled()
    expect(heroButton().textContent).toContain('Pulling your records')
    expect(heroButton().disabled).toBe(true)
    b.reject(new Error('offline'))
    await flush()
    expect(hero.querySelector('.ot-check-result')).toBeNull()
    expect(text(hero.querySelector('[role="alert"]'))).toContain("We couldn't complete the lookup")
    expect(completed).not.toHaveBeenCalled()
    expect(heroButton().disabled).toBe(false)
  })
})
