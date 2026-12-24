import { loadNeutralOfficialCalendarRuntime, NEUTRAL_CALENDAR_URL, verifyAndCopyNeutralDeadlineEvidence } from "@/lib/fulfillment-runtime/neutral-deadline-gateway"

function response(body: string, options: { type?: string; status?: number } = {}): Response {
  const bytes = Buffer.from(body); let sent = false
  return { ok: (options.status ?? 200) === 200, status: options.status ?? 200, redirected: false, url: NEUTRAL_CALENDAR_URL, headers: { get: (name: string) => name.toLowerCase() === "content-type" ? (options.type ?? "text/html; charset=utf-8") : null }, body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array(bytes) }), cancel: async () => {} }) } } as any
}

async function withFetch(value: Response, run: () => Promise<void>) { const prior = globalThis.fetch; (globalThis as any).fetch = async () => value; try { await run() } finally { (globalThis as any).fetch = prior } }

import { TOWNSHIPS } from '@/lib/townships'
import { ASSESSOR_CONTEXT } from '@/lib/deadlines/assessor-calendar-context'
const field = (label: string, key: string, day: string | null) => `
  <div><span class="label-a">${label}</span>${day ? `
    <div class="field--name-field-${key}">
      <time datetime="2026-09-${day}T12:00:00Z">9/${day}/2026</time>
    </div>` : ''}
  </div>`
const card = (name: string, dated = true) => `
  <div class="views-row">
    <div class="row ${dated ? 'On' : 'Off'} title">
      <div class="views-field-title">${name}</div>
      <div class="${dated ? 'open-appeal' : 'appeal-options'}">${dated ? 'Open For Appeals Until 9/24/2026' : ''}</div>
    </div>
    <div class="row copy">
      ${field('Reassessment Notice Date', 'reassessment-notice-date', dated ? '01' : null)}
      ${field('Last File Date', 'last-file-date', dated ? '24' : null)}
      <div class="field--name-field-board-of-review-appeal-dat"><time datetime="2027-01-01">1/1/2027</time></div>
    </div>
  </div>`
const groups = ['South &amp; West Suburban Cook County', 'North Suburbs &amp; City of Chicago']
const section = (index: number, cards: string) => `
  <section class="paragraph--type--township-set">
    <h2 class="field--name-field-title">2026 Assessment Calendar: ${groups[index]}</h2>
    <div class="field--name-field-long-text">${ASSESSOR_CONTEXT[index]}</div>
    <div class="field--name-field-assessment"><div class="paragraph--type--assessment-calendar-set">
      <div class="field--name-field-set">${cards}</div>
    </div></div>
  </section>`
const fixture = () => `<!doctype html><html><head></head><body>
  <main class="region-content"><h1 class="page-title">Assessment &amp; Appeal Calendar</h1>
    ${groups.map((_, index) => section(index, TOWNSHIPS
      .filter(t => (t.district === 'south-west-suburbs') === (index === 0))
      .map(t => card(t.name === 'Lake View' ? 'Lakeview' : t.name, t.slug !== 'orland'))
      .join(''))).join('')}
  </main></body></html>`

test.each([["2026-10-01", "closed"], ["2026-08-31", "upcoming"], ["2026-09-24", "open"]])("records calendar preserves actual status on %s", async (day,status) => {
  const prior=process.env
  process.env={...prior, OT_RECORDS_YEAR_ROUND:"true"}
  jest.useFakeTimers().setSystemTime(new Date(`${day}T15:00:00Z`))
  try {
    await withFetch(response(fixture()), async () => {
      const result=await loadNeutralOfficialCalendarRuntime({subjectPin:"14000000000000",subjectTownship:"Lake"})
      expect(result).toMatchObject({ok:true,evidence:{deadline:{status,closeDate:"2026-09-24",businessDayCutoffAllowed:false}}})
      if(result.ok) expect(verifyAndCopyNeutralDeadlineEvidence(result.evidence)).toEqual(Buffer.from(fixture()))
    })
  } finally { jest.useRealTimers(); process.env=prior }
})

test.each([
  ["forged html", response("not an official calendar")],
  ["wrong content type", response("x", { type: "application/json" })],
  ["bad status", response("x", { status: 503 })],
])("runtime calendar fails closed on %s", async (_name, value) => {
  await withFetch(value, async () => { await expect(loadNeutralOfficialCalendarRuntime({ subjectPin: "14000000000000", subjectTownship: "Lake" })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_DEADLINE_UNAVAILABLE" }) })
})

test("runtime calendar rejects final URL drift", async () => {
  const value = response("x"); Object.defineProperty(value, "url", { value: "https://example.test/" })
  await withFetch(value, async () => { await expect(loadNeutralOfficialCalendarRuntime({ subjectPin: "14000000000000", subjectTownship: "Lake" })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_DEADLINE_UNAVAILABLE" }) })
})

test("copy boundary rejects a forged deadline evidence object", () => {
  expect(verifyAndCopyNeutralDeadlineEvidence({ deadline: { snapshotSha256: "a".repeat(64) } as any, sourceBytes: Buffer.from("x"), sourceBytesSha256: "a".repeat(64), deadlineEvidenceSha256: "b".repeat(64) })).toBeNull()
})

test("body stall is aborted and cancelled", async () => {
  jest.useFakeTimers()
  const cancel = jest.fn(async () => {})
  const value = { ok: true, status: 200, redirected: false, url: NEUTRAL_CALENDAR_URL, headers: { get: () => "text/html" }, body: { getReader: () => ({ read: () => new Promise(() => {}), cancel }) } } as any
  const prior = globalThis.fetch; (globalThis as any).fetch = async () => value
  try { const pending = loadNeutralOfficialCalendarRuntime({ subjectPin: "14000000000000", subjectTownship: "Lake" }); await jest.advanceTimersByTimeAsync(15_001); await expect(pending).resolves.toEqual({ ok: false, blocker: "NEUTRAL_DEADLINE_UNAVAILABLE" }); expect(cancel).toHaveBeenCalled() } finally { (globalThis as any).fetch = prior; jest.useRealTimers() }
})
