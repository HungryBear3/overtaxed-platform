import React from 'react';
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import HomePage from '@/components/ot-design/HomePage';
import {CC_02} from '@/lib/copy/canonical';
import {canonicalFreeCheckOutcome} from '@/lib/free-check-outcome-contract';
const original=global.fetch;
afterEach(()=>{global.fetch=original});
async function load(reply:unknown){
 const fetchMock=jest.fn().mockResolvedValueOnce({ok:true,json:async()=>({ok:true,result:{address:'Example Ave',township:'Oak Park',compCount:0,sharedMetric:null}})}).mockResolvedValueOnce({ok:true,json:async()=>reply});
 global.fetch=fetchMock;
 render(<HomePage/>);
 fireEvent.change(screen.getAllByPlaceholderText('123 S Sample Ave, La Grange IL')[1],{target:{value:'123 Example Ave, Oak Park IL'}});
 fireEvent.click(screen.getByRole('button',{name:/check my assessment/i}));
 const form=await screen.findByRole('form',{name:/free check follow-up reminders/i});
 expect(form.compareDocumentPosition(screen.getByText(/We are not offering a filing package/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 const button=within(form).getByRole('button'), box=within(form).getByRole('checkbox') as HTMLInputElement;
 expect(box.checked).toBe(false);expect(fetchMock).toHaveBeenCalledTimes(1);
 fireEvent.click(box);expect((button as HTMLButtonElement).disabled).toBe(true);
 fireEvent.change(within(form).getByRole('textbox'),{target:{value:'test@example.invalid'}});
 fireEvent.click(button);expect(fetchMock).toHaveBeenCalledTimes(2);
 expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({email:'test@example.invalid',emailConsent:true,smsConsent:false,township:'Oak Park'});
 return form;
}
test('closed result has a prominent optional preference before no-offer text; no reminder promise',async()=>{
 await load({ok:true,status:'received'});
 expect(await screen.findByText(/No deadline reminder is scheduled/)).toBeTruthy();
});
test('unknown response cannot confirm enrollment',async()=>{await load({ok:true});expect(await screen.findByText(/could not confirm/i)).toBeTruthy()});
test('suppression survives',async()=>{await load({ok:true,status:'received'});expect(await screen.findByText(/opt-out remains/)).toBeTruthy()});

// jsdom component runtime, not a browser. Every property, date and email is fictional.
describe('an unsaved preference when the window goes stale', () => {
  const NOW = '2026-03-10T17:00:00.000Z'; // Noon in Chicago.
  const SERVING_MS = 15 * 60_000;
  const EMAIL = 'typed@example.invalid';
  const FIRST = {address: '1 FICTIONAL FIXTURE WAY', township: 'Lake View'};
  const SECOND = {address: '2 FICTIONAL FIXTURE WAY', township: 'Cicero'};
  const originalScrollTo = window.scrollTo;

  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date(NOW),
      // React's async act needs these to be real.
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'performance'],
    });
    Object.defineProperty(window, 'scrollTo', {value: jest.fn(), writable: true, configurable: true});
  });

  afterEach(() => {
    cleanup();
    jest.clearAllTimers();
    jest.useRealTimers();
    Object.defineProperty(window, 'scrollTo', {value: originalScrollTo, writable: true, configurable: true});
  });

  /** An eligible result whose window is sourced and fresh at the current fake clock. */
  function eligible({address, township}: typeof FIRST) {
    return {
      success: true,
      disclosure: CC_02,
      outcome: canonicalFreeCheckOutcome('supportive', null),
      subject: {
        pin: '99-99-999-999-9999',
        address,
        city: 'CHICAGO',
        zipCode: '60600',
        township,
        assessedTotalValue: 30000,
        marketValue: null,
      },
      compCount: 0,
      comps: [],
      appealWindowStatus: {
        township,
        status: 'open',
        openDate: '2026-01-01',
        closeDate: '2026-03-20',
        pendingReason: null,
        showDates: true,
        showCountdown: true,
        allowCheckout: true,
        sourceUrl: 'https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines',
        retrievedAt: new Date().toISOString(),
        freshnessExpiresAt: new Date(Date.now() + SERVING_MS).toISOString(),
      },
      source: 'Cook County Open Data',
    };
  }

  /** Answers checks in order and keeps lookups and enrollments apart. */
  function installFetch(...properties: (typeof FIRST)[]) {
    const pending = [...properties];
    const fetchMock = jest.fn(async (url: string, _init?: RequestInit) => {
      if (url === '/api/followups/enroll') {
        return {ok: true, status: 200, json: async (): Promise<unknown> => ({ok: true, status: 'received'})};
      }
      const next = pending.shift();
      if (url !== '/api/free-check' || !next) throw new Error(`Unexpected request: ${url}`);
      const data = eligible(next);
      return {ok: true, status: 200, json: async (): Promise<unknown> => data};
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const bodies = (path: string) =>
      fetchMock.mock.calls.filter(([url]) => url === path).map(([, init]) => JSON.parse(String(init?.body)));
    return {
      total: () => fetchMock.mock.calls.length,
      checks: () => bodies('/api/free-check'),
      enrollments: () => bodies('/api/followups/enroll'),
    };
  }

  /** Fire an event and let its request settle without moving the clock. */
  const settle = (fire: () => void) =>
    act(async () => {
      fire();
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });

  async function submitHero(value: string) {
    fireEvent.change(screen.getAllByPlaceholderText('123 S Sample Ave, La Grange IL')[1], {target: {value}});
    const button = screen.getByRole('button', {name: /check my assessment/i});
    await settle(() => { fireEvent.click(button); });
  }

  function panel() {
    const found = document.querySelector('.ot-check-result');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  }
  const form = () => within(panel()).getByRole('form', {name: /free check follow-up reminders/i});
  const email = () => within(form()).getByRole('textbox') as HTMLInputElement;
  const consent = () => within(form()).getByRole('checkbox') as HTMLInputElement;
  const offer = () => panel().querySelector('a[href="/checkout?plan=diy"]');
  const strip = () => panel().querySelector('.ot-deadline') as HTMLElement;
  const provenance = () => panel().querySelector('[data-testid="township-deadline-provenance"]');

  function typePreference() {
    expect(email().value).toBe('');
    expect(consent().checked).toBe(false);
    fireEvent.change(email(), {target: {value: EMAIL}});
    fireEvent.click(consent());
    expectPreferenceKept();
  }

  function expectPreferenceKept() {
    expect({email: email().value, consent: consent().checked}).toEqual({email: EMAIL, consent: true});
  }

  function expectPreferenceEmpty() {
    expect({email: email().value, consent: consent().checked}).toEqual({email: '', consent: false});
  }

  function expectOffered(township: string) {
    expect(offer()).not.toBeNull();
    expect(strip().textContent).toContain(`${township} window closes Mar 20, 2026`);
    expect(strip().textContent).toContain('until close');
    expect(provenance()).not.toBeNull();
  }

  /** The offer and every deadline claim are gone, and the form still leads the no-offer text. */
  function expectRetired() {
    expect(offer()).toBeNull();
    expect(strip().textContent).not.toContain('window closes');
    expect(strip().textContent).not.toContain('until close');
    expect(strip().textContent).toContain('County calendar');
    expect(provenance()).toBeNull();
    expect(panel().textContent).not.toContain('Deadline shown as published by');
    const noOffer = within(panel()).getByText(/We are not offering a filing package/);
    expect(form().compareDocumentPosition(noOffer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }

  async function showFirst(...later: (typeof FIRST)[]) {
    const requests = installFetch(FIRST, ...later);
    render(<HomePage/>);
    await submitHero('1 Fictional Fixture Way, Chicago IL 60600');
    expectOffered(FIRST.township);
    expect(requests.total()).toBe(1);
    expect(requests.checks()[0]).toMatchObject({mode: 'address', address: '1 Fictional Fixture Way, Chicago IL 60600'});
    expect(requests.checks()[0]).not.toHaveProperty('email');
    return requests;
  }

  function expectNothingEnrolled(requests: ReturnType<typeof installFetch>, checks: number) {
    expect(requests.enrollments()).toEqual([]);
    expect(requests.checks()).toHaveLength(checks);
    expect(requests.total()).toBe(checks);
  }

  test('keeps the typed email and consent through the expiry timer and submits only on request', async () => {
    const requests = await showFirst();
    typePreference();

    act(() => { jest.advanceTimersByTime(SERVING_MS - 1); });
    expectOffered(FIRST.township);
    expectPreferenceKept();

    act(() => { jest.advanceTimersByTime(1); });
    expectRetired();
    expectPreferenceKept();
    expectNothingEnrolled(requests, 1);

    const save = within(form()).getByRole('button');
    await settle(() => { fireEvent.click(save); });
    expect(requests.enrollments()).toEqual([
      {email: EMAIL, emailConsent: true, smsConsent: false, township: FIRST.township},
    ]);
    expect(requests.total()).toBe(2);
    expect(within(panel()).getByText(/Request received/)).toBeTruthy();
  });

  // Moving the system clock does not run timers, as in a suspended tab.
  test.each<[string, () => void]>([
    ['focus', () => { window.dispatchEvent(new Event('focus')); }],
    ['pageshow', () => { window.dispatchEvent(new Event('pageshow')); }],
    ['visibilitychange', () => { document.dispatchEvent(new Event('visibilitychange', {bubbles: true})); }],
  ])('keeps the typed email and consent when %s retires the window', async (_label, resume) => {
    const requests = await showFirst();
    typePreference();

    jest.setSystemTime(new Date(Date.parse(NOW) + SERVING_MS + 60_000));
    expectOffered(FIRST.township);
    act(resume);

    expectRetired();
    expectPreferenceKept();
    expectNothingEnrolled(requests, 1);
  });

  test.each<[string, boolean]>([
    ['while the first offer is live', false],
    ['after the first window went stale', true],
  ])('starts empty for another property checked %s', async (_label, expireFirst) => {
    const requests = await showFirst(SECOND);
    typePreference();
    if (expireFirst) {
      act(() => { jest.advanceTimersByTime(SERVING_MS); });
      expectRetired();
    }

    fireEvent.click(within(panel()).getByRole('button', {name: /check another/i}));
    expect(document.querySelector('.ot-check-result')).toBeNull();
    await submitHero('2 Fictional Fixture Way, Chicago IL 60600');

    expect(panel().textContent).toContain(SECOND.address);
    expectOffered(SECOND.township);
    expectPreferenceEmpty();
    expectNothingEnrolled(requests, 2);
  });

  test('starts empty when the sticky bar checks another property', async () => {
    const requests = await showFirst(SECOND);
    typePreference();

    fireEvent.change(document.querySelector('.ot-sticky-bar-input') as HTMLInputElement, {
      target: {value: '2 Fictional Fixture Way, Chicago IL 60600'},
    });
    const sticky = document.querySelector('.ot-sticky-bar-form') as HTMLFormElement;
    await settle(() => { fireEvent.submit(sticky); });

    expect(panel().textContent).toContain(SECOND.address);
    expectOffered(SECOND.township);
    expectPreferenceEmpty();
    expectNothingEnrolled(requests, 2);
  });
});
