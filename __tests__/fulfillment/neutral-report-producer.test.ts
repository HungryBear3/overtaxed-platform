/** @jest-environment node */
import { createHash } from "node:crypto"
import { constants, inflateSync } from "node:zlib"
import { ASSESSOR_CONTEXT } from "@/lib/deadlines/assessor-calendar-context"
import { TOWNSHIPS } from "@/lib/townships"
import { assessedPerSqftDisplay } from "@/lib/fulfillment/neutral-report-content"
import { produceNeutralReport } from "@/lib/fulfillment-runtime/neutral-report-producer"
import { installNeutralTestRuntime, TestNeutralRepository } from "@/test-support/neutral-report-runtime"

import { NEUTRAL_REPORT_COMMERCE_POLICY, neutralBundleKey, neutralOrderReservationKey } from "@/lib/commerce/neutral-report-policy"
import { prismaNeutralReportRepository } from "@/lib/fulfillment-runtime/neutral-report-repository"
const mockRows = jest.fn(), mockExecute = jest.fn()
jest.mock("@/lib/fulfillment-runtime/neutral-db", () => ({neutralPrisma: () => ({$queryRaw:mockRows,$executeRaw:mockExecute})}))

const pin = "14000000000000", other = "14000000000001"
const field = (label: string, key: string) => `<div><span class="label-a">${label}</span><div class="field--name-field-${key}"><time datetime="2026-09-${key === "last-file-date" ? "24" : "01"}T12:00:00Z">9/${key === "last-file-date" ? "24" : "01"}/2026</time></div></div>`
const card = (name: string) => `<div class="views-row"><div class="row On title"><div class="views-field-title">${name}</div><div class="open-appeal">Open For Appeals Until 9/24/2026</div></div><div class="row copy">${field("Reassessment Notice Date", "reassessment-notice-date")}${field("Last File Date", "last-file-date")}</div></div>`
const groups = ["South &amp; West Suburban Cook County", "North Suburbs &amp; City of Chicago"]
function calendarHtml() { return `<!doctype html><html><body><main class="region-content"><h1 class="page-title">Assessment &amp; Appeal Calendar</h1>${groups.map((group, index) => `<section class="paragraph--type--township-set"><h2 class="field--name-field-title">2026 Assessment Calendar: ${group}</h2><div class="field--name-field-long-text">${ASSESSOR_CONTEXT[index]}</div><div class="field--name-field-assessment"><div class="paragraph--type--assessment-calendar-set"><div class="field--name-field-set">${TOWNSHIPS.filter(t => (t.district === "south-west-suburbs") === (index === 0)).map(t => card(t.name === "Lake View" ? "Lakeview" : t.name)).join("")}</div></div></div></section>`).join("")}</main></body></html>` }

function countyRows(url: string): unknown[] {
  const parsed = new URL(url), id = parsed.pathname.split("/").pop()!.replace(".json", "")
  if (id === "pabr-t5kh" && parsed.searchParams.get("$where")!.includes(`pin='${pin}'`)) return [{ pin, year: "2026", class: "203", township_code: "70", township_name: "Lake", nbhd_code: "12" }]
  if (id === "pabr-t5kh" && parsed.searchParams.get("$where")!.includes(`pin='${other}'`)) return [{ pin: other, year: "2026", class: "203", township_code: "70", township_name: "Lake", nbhd_code: "12" }]
  if (id === "pabr-t5kh") return [pin, other].map(pin => ({ pin, year: "2026", class: "203", township_code: "70", township_name: "Lake", nbhd_code: "12" }))
  if (id === "x54s-btds") return [pin, other].map(pin => ({ pin, year: "2026", class: "203", township_code: "70", char_bldg_sf: "1200", char_yrblt: "1950", char_type_resd: "1 Story", pin_num_cards: "1", tieback_key_pin: null, tieback_proration_rate: null, card_proration_rate: "0" }))
  if (id === "uzyt-m557") return [pin, other].map((pin, i) => ({ pin, year: "2026", class: "203", township_code: "70", nbhd: "12", mailed_tot: String(30000 + i) }))
  if (id === "3723-97qp") return [pin, other].map((pin, i) => ({ pin, year: "2026", prop_address_full: `${i + 1} TEST ST`, prop_address_city_name: "Chicago", prop_address_state: "IL" }))
  return []
}
function fake(body: string, url: string, type: string) { const bytes = Buffer.from(body); let sent = false; return { ok: true, status: 200, redirected: false, url, headers: { get: (name: string) => name.toLowerCase() === "content-type" ? type : null }, body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array(bytes) }), cancel: async () => {} }) }, text: async () => body } as any }
async function withRuntimeFetch(run: (repo: TestNeutralRepository) => Promise<void>, mutate?: (url: string, response: any) => any, repo = new TestNeutralRepository()) {
  jest.useFakeTimers(); jest.setSystemTime(new Date("2026-09-15T15:00:00Z"))
  const prior = globalThis.fetch
  const uninstall = installNeutralTestRuntime(repo)
  ;(globalThis as any).fetch = async (url: string) => { const base = url.includes("assessment-calendar") ? fake(calendarHtml(), url, "text/html; charset=utf-8") : fake(JSON.stringify(countyRows(url)), url, "application/json; charset=utf-8"); return mutate?.(url, base) ?? base }
  try { await run(repo) } finally { uninstall(); (globalThis as any).fetch = prior; jest.useRealTimers() }
}

test.each([["2026-10-01", "closed"], ["2026-08-31", "upcoming"], ["2026-09-24", "open"]])("dated report produces real files with %s calendar evidence", async (day,status) => {
  const prior = process.env
  process.env = { ...prior, OT_RECORDS_YEAR_ROUND: "true" }
  try {
    await withRuntimeFetch(async repo => {
      jest.setSystemTime(new Date(`${day}T15:00:00Z`))
      const result = await produceNeutralReport({orderId:"ord_dated",propertyPin:pin})
      expect(result).toMatchObject({ok:true})
      if(!result.ok) return
      const write = repo.confirmed.get(result.receipt.key)!.write
      expect(write.deadline).toMatchObject({status,businessDayCutoffAllowed:false})
      expect(write.pdf.subarray(0,4).toString()).toBe("%PDF")
      expect(write.csv.length).toBeGreaterThan(0)
    })
  } finally { process.env=prior }
})

import { loadNeutralCheckoutOfficialProperty } from "@/lib/commerce/neutral-checkout-runtime"
import { neutralReportDigest, produceNeutralReport as generate, type NeutralReportReceipt, type NeutralReportRepository, type NeutralReportWrite } from "@/lib/fulfillment/neutral-report-content"

const checkoutWindow = {pin, townshipKey:"lake", status:"open", closeDate:"2026-09-24", sourceUrl:"https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines"}
test("checkout seals exact bytes; delayed production never fetches a replacement",async()=>{
  await withRuntimeFetch(async repository=>{
    const checkout=await loadNeutralCheckoutOfficialProperty(pin,checkoutWindow)
    expect(checkout?.capture).toBeTruthy()
    if (!checkout?.capture) return
    const orderId="ord_admitted"
    const capture=checkout.capture
    const authority={orderId,propertyPin:pin,reservationId:"reservation",...capture.binding}
    const saved=JSON.stringify(capture.payload)
    jest.advanceTimersByTime(60000)
    const fetchAgain=jest.fn(async()=>{ throw Error("no reacquisition") })
    globalThis.fetch=fetchAgain
    const runtime={active:true,repository,admission:{authority,read:async()=>saved}}
    const result=await generate({orderId,propertyPin:pin},runtime)
    expect(result).toMatchObject({ok:true,receipt:{dataEvidenceSha256:authority.dataEvidenceSha256,deadlineEvidenceSha256:authority.deadlineEvidenceSha256}})
    expect(fetchAgain).not.toHaveBeenCalled()
    if(result.ok){
      const stored=repository.confirmed.get(result.receipt.key)!.write
      expect(JSON.parse(stored.manifestJson).generatedAt).toBe("2026-09-15T15:01:00.000Z")
      expect(stored.deadline).toMatchObject({retrievedAt:"2026-09-15T15:00:00.000Z"})
    }
  })
})
test.each(["foreign", "corrupt", "missing", "stale", "wrong digest", "extra page"])("no replacement fetch or write for %s admission",async kind=>{
  await withRuntimeFetch(async repository=>{
    const capture=(await loadNeutralCheckoutOfficialProperty(pin,checkoutWindow))!.capture!
    const orderId="ord_bad"
    const authority={orderId,propertyPin:pin,reservationId:"reservation",...capture.binding}
    const payload=JSON.parse(JSON.stringify(capture.payload))
    if(kind==="foreign") authority.orderId="other"
    if(kind==="wrong digest") authority.admissionSha256="b".repeat(64)
    if(kind==="corrupt") payload.pages[0].bytes="W10="
    if(kind==="extra page") payload.pages.push(payload.pages[0])
    if(kind==="stale") jest.advanceTimersByTime(86400001)
    const fetchAgain=jest.fn(async()=>{ throw Error("no reacquisition") })
    globalThis.fetch=fetchAgain
    const result=await generate({orderId,propertyPin:pin},{active:true,repository,admission:{authority,read:async()=>kind==="missing"?null:JSON.stringify(payload)}})
    expect(result.ok).toBe(false)
    expect(repository.confirmed.size).toBe(0)
    expect(fetchAgain).not.toHaveBeenCalled()
  })
})
// Models the durable reservation row shared by separate producer invocations.
function durableReservation() {
  const state: { status: "RESERVED" | "STAGED" | "PROMOTED" | "QUARANTINED"; write: NeutralReportWrite | null; receipt: NeutralReportReceipt | null; stages: number } = { status: "RESERVED", write: null, receipt: null, stages: 0 }
  const repository: NeutralReportRepository = {
    reserveOrder: async (_orderId, _key, propertyPin) => state.status === "QUARANTINED" ? { outcome: "CONFLICT" } : { outcome: "CONFIRMED", value: propertyPin },
    readOrderBinding: async () => pin,
    reserve: async () => state.status === "QUARANTINED" ? { outcome: "CONFLICT" } : { outcome: "CONFIRMED", value: state.receipt },
    stage: async (key, write) => {
      if (state.status !== "RESERVED") return { outcome: "CONFLICT" }
      const manifest = JSON.parse(write.manifestJson)
      state.write = write
      state.receipt = { key, manifestSha256: neutralReportDigest(write.manifestJson), pdfSha256: neutralReportDigest(write.pdf), csvSha256: neutralReportDigest(write.csv), dataEvidenceSha256: manifest.dataEvidenceSha256, deadlineEvidenceSha256: manifest.deadlineEvidenceSha256 }
      state.status = "STAGED"; state.stages++
      return { outcome: "CONFIRMED", value: undefined as never }
    },
    readStaged: async () => state.status === "STAGED" ? state.write : null,
    promote: async (_key, receipt) => {
      if (state.status !== "STAGED" && state.status !== "PROMOTED") return { outcome: "UNKNOWN" }
      state.status = "PROMOTED"
      return { outcome: "CONFIRMED", value: receipt }
    },
    readConfirmed: async () => state.status === "PROMOTED" && state.write && state.receipt ? { write: state.write, receipt: state.receipt } : null,
    quarantine: async () => { if (state.status !== "PROMOTED") state.status = "QUARANTINED" },
  }
  return { state, repository }
}
async function admittedOrder(orderId: string) {
  const capture=(await loadNeutralCheckoutOfficialProperty(pin,checkoutWindow))!.capture!
  const authority={orderId,propertyPin:pin,reservationId:"reservation",...capture.binding}
  const saved=JSON.stringify(capture.payload)
  ;(globalThis as any).fetch=jest.fn(async()=>{ throw Error("no reacquisition") })
  return {authority,read:async()=>saved}
}
// Runs an invocation until its bundle is staged, then holds it before promotion.
async function holdBeforePromote(orderId: string, repository: NeutralReportRepository, admission: Awaited<ReturnType<typeof admittedOrder>>) {
  let reached!: () => void, release!: () => void
  const atPromote=new Promise<void>(resolve=>{ reached=resolve }), gate=new Promise<void>(resolve=>{ release=resolve })
  const held: NeutralReportRepository={...repository,promote:async(key,receipt)=>{ reached(); await gate; return repository.promote(key,receipt) }}
  const result=generate({orderId,propertyPin:pin},{active:true,repository:held,admission})
  await atPromote
  return {result,release}
}

test("a retry after a crash between stage and promote promotes the staged receipt",async()=>{
  await withRuntimeFetch(async()=>{
    const orderId="ord_crash_after_stage", {state,repository}=durableReservation(), admission=await admittedOrder(orderId)
    await holdBeforePromote(orderId,repository,admission) // never released: the first process is gone
    expect(state.status).toBe("STAGED")
    const receipt=state.receipt
    jest.advanceTimersByTime(60000)
    await expect(generate({orderId,propertyPin:pin},{active:true,repository,admission})).resolves.toEqual({ok:true,receipt})
    expect(state).toMatchObject({status:"PROMOTED",stages:1})
  })
})

test("a duplicate delivery that loses the stage race converges on the winner's receipt",async()=>{
  await withRuntimeFetch(async()=>{
    const orderId="ord_duplicate_delivery", {state,repository}=durableReservation(), admission=await admittedOrder(orderId)
    const winner=await holdBeforePromote(orderId,repository,admission)
    const receipt=state.receipt
    jest.advanceTimersByTime(60000)
    // The duplicate read the reservation before the winner staged.
    let reads=0
    const stage=jest.fn(repository.stage)
    const duplicate: NeutralReportRepository={...repository,stage,reserve:async(id,key)=>reads++===0?{outcome:"CONFIRMED",value:null}:repository.reserve(id,key)}
    await expect(generate({orderId,propertyPin:pin},{active:true,repository:duplicate,admission})).resolves.toEqual({ok:true,receipt})
    expect(stage).toHaveBeenCalledTimes(1)
    winner.release()
    await expect(winner.result).resolves.toEqual({ok:true,receipt})
    expect(state).toMatchObject({status:"PROMOTED",stages:1})
  })
})

test.each(["bytes","data evidence","deadline evidence"])("a staged bundle with mismatched %s is never promoted",async kind=>{
  await withRuntimeFetch(async()=>{
    const orderId="ord_bad_stage", {state,repository}=durableReservation(), admission=await admittedOrder(orderId)
    await holdBeforePromote(orderId,repository,admission)
    if(kind==="bytes") state.write={...state.write!,csv:Buffer.from("tampered")}
    if(kind==="data evidence") admission.authority.dataEvidenceSha256="b".repeat(64)
    if(kind==="deadline evidence") admission.authority.deadlineEvidenceSha256="b".repeat(64)
    await expect(generate({orderId,propertyPin:pin},{active:true,repository,admission})).resolves.toEqual({ok:false,blocker:"NEUTRAL_REPLAY_CONFLICT"})
    expect(state.status).toBe("QUARANTINED")
  })
})

test("temporary interruptions leave the staged order resumable",async()=>{
  await withRuntimeFetch(async()=>{
    const orderId="ord_transient", {state,repository}=durableReservation(), admission=await admittedOrder(orderId)
    const failedPromote: NeutralReportRepository={...repository,promote:async()=>{ throw Error("connection lost") }}
    await expect(generate({orderId,propertyPin:pin},{active:true,repository:failedPromote,admission})).resolves.toEqual({ok:false,blocker:"NEUTRAL_PROMOTE_UNKNOWN"})
    expect(state.status).toBe("STAGED")
    const unreadable: NeutralReportRepository={...repository,readStaged:async()=>{ throw Error("NEUTRAL_STORAGE_UNAVAILABLE") }}
    await expect(generate({orderId,propertyPin:pin},{active:true,repository:unreadable,admission})).resolves.toEqual({ok:false,blocker:"NEUTRAL_STAGE_UNKNOWN"})
    expect(state.status).toBe("STAGED")
    await expect(generate({orderId,propertyPin:pin},{active:true,repository,admission})).resolves.toEqual({ok:true,receipt:state.receipt})
  })
})

test("production repository exposes only a column-bound staged receipt and promotes it despite jsonb key order",async()=>{
  const orderId="ord_staged_row", key=neutralBundleKey(orderId,pin,NEUTRAL_REPORT_COMMERCE_POLICY.version)
  const receipt={key,manifestSha256:"1".repeat(64),pdfSha256:"2".repeat(64),csvSha256:"3".repeat(64),dataEvidenceSha256:"4".repeat(64),deadlineEvidenceSha256:"5".repeat(64)}
  // PostgreSQL jsonb returns shorter keys first, not insertion order.
  const stored={key,csvSha256:receipt.csvSha256,pdfSha256:receipt.pdfSha256,manifestSha256:receipt.manifestSha256,dataEvidenceSha256:receipt.dataEvidenceSha256,deadlineEvidenceSha256:receipt.deadlineEvidenceSha256}
  const row={id:"reservation",orderId,propertyPin:pin,reservationKey:neutralOrderReservationKey(orderId),status:"STAGED",bundleSha256:"6".repeat(64),manifestSha256:receipt.manifestSha256,pdfSha256:receipt.pdfSha256,csvSha256:receipt.csvSha256,dataEvidenceSha256:receipt.dataEvidenceSha256,deadlineEvidenceSha256:receipt.deadlineEvidenceSha256,admissionSha256:neutralReportDigest(JSON.stringify({pin,policy:NEUTRAL_REPORT_COMMERCE_POLICY.version,data:receipt.dataEvidenceSha256,deadline:receipt.deadlineEvidenceSha256})),privateReferences:{locator:"private",receipt:stored}}
  mockRows.mockResolvedValueOnce([row])
  await expect(prismaNeutralReportRepository.reserve(orderId,key)).resolves.toEqual({outcome:"CONFIRMED",value:receipt})
  for(const changed of [{pdfSha256:"a".repeat(64)},{dataEvidenceSha256:"a".repeat(64)},{admissionSha256:"a".repeat(64)},{privateReferences:null}]) {
    mockRows.mockResolvedValueOnce([{...row,...changed}])
    await expect(prismaNeutralReportRepository.reserve(orderId,key)).resolves.toEqual({outcome:"CONFLICT"})
  }
  mockRows.mockResolvedValueOnce([row]); mockExecute.mockResolvedValueOnce(1)
  await expect(prismaNeutralReportRepository.promote(key,receipt)).resolves.toEqual({outcome:"CONFIRMED",value:receipt})
  mockRows.mockResolvedValueOnce([row])
  await expect(prismaNeutralReportRepository.promote(key,{...receipt,pdfSha256:"a".repeat(64)})).resolves.toEqual({outcome:"CONFLICT"})
  expect(mockExecute).toHaveBeenCalledTimes(1)
})

test("a different township cannot supply checkout calendar evidence", async()=>{
  await withRuntimeFetch(async()=>{
    expect(await loadNeutralCheckoutOfficialProperty(pin,{...checkoutWindow,townshipKey:"evanston"})).toBeNull()
  })
})

test("production reserve accepts the real producer key only for that parcel", async () => {
  await withRuntimeFetch(async () => {
    const orderId = "ord_key_parity"
    const result = await produceNeutralReport({orderId,propertyPin:pin})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const row = {orderId, reservationKey:neutralOrderReservationKey(orderId), status:"RESERVED"}
    mockRows.mockResolvedValueOnce([{...row,propertyPin:other}]).mockResolvedValueOnce([{...row,propertyPin:pin}])
    await expect(prismaNeutralReportRepository.reserve(orderId,result.receipt.key)).resolves.toEqual({outcome:"CONFLICT"})
    await expect(prismaNeutralReportRepository.reserve(orderId,result.receipt.key)).resolves.toEqual({outcome:"CONFIRMED",value:null})
  })
})

test("global-fetch producer atomically persists exact artifacts/evidence and returns only durable receipt", async () => {
  await withRuntimeFetch(async () => {
    const result = await produceNeutralReport({ orderId: "ord_fixture", propertyPin: pin })
    expect(result.ok).toBe(true); if (!result.ok) return
    expect(result).toEqual({ ok: true, receipt: expect.objectContaining({ key: expect.stringMatching(/^neutral-order\/[0-9a-f]{64}$/), pdfSha256: expect.stringMatching(/^[0-9a-f]{64}$/), dataEvidenceSha256: expect.stringMatching(/^[0-9a-f]{64}$/) }) })
    expect(result).not.toHaveProperty("pdf"); expect(result).not.toHaveProperty("manifest")
  })
  await withRuntimeFetch(async repo => {
    const result=await produceNeutralReport({orderId:"ord_unicode_regression",propertyPin:pin});expect(result.ok).toBe(true);if(!result.ok)return
    const stored=repo.confirmed.get(result.receipt.key);expect(stored).toBeTruthy()
    for(const bytes of [stored!.write.pdf,stored!.write.csv]){
      expect(bytes.includes(Buffer.from("\\u{2014}","ascii"))).toBe(false)
      expect(bytes.includes(Buffer.from("\\u2014","ascii"))).toBe(false)
    }
  })
  await withRuntimeFetch(async repo => {
    repo.mutateRead = value => { value.dataPages[0].bytes[0] ^= 1; return value }
    await expect(produceNeutralReport({ orderId: "ord_fixture", propertyPin: pin })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_STAGE_VERIFY_FAILED" })
  })
})

test("persistence readback mutation and cross-field corruption fail closed", async () => {
  await withRuntimeFetch(async repo => {
    repo.mutateRead = value => { value.pdf[0] ^= 1; return value }
    await expect(produceNeutralReport({ orderId: "ord_fixture", propertyPin: pin })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_STAGE_VERIFY_FAILED" })
  })
  await withRuntimeFetch(async repo => {
    repo.mutateRead = value => ({ ...value, manifestJson: value.manifestJson.replace("ord_fixture", "ord_forged") })
    await expect(produceNeutralReport({ orderId: "ord_fixture", propertyPin: pin })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_STAGE_VERIFY_FAILED" })
  })
})

test("calendar final URL/type and forged HTML refuse before persistence", async () => {
  for (const mutation of [
    (url: string, response: any) => url.includes("assessment-calendar") ? { ...response, url: "https://example.test/" } : response,
    (url: string, response: any) => url.includes("assessment-calendar") ? { ...response, headers: { get: () => "application/json" } } : response,
    (url: string, response: any) => url.includes("assessment-calendar") ? fake("forged", url, "text/html") : response,
  ]) await withRuntimeFetch(async () => { await expect(produceNeutralReport({ orderId: "ord_fixture", propertyPin: pin })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_DEADLINE_UNAVAILABLE" }) }, mutation)
})

test("content-address replay cannot overwrite an existing durable bundle", async () => {
  await withRuntimeFetch(async () => {
    const first = await produceNeutralReport({ orderId: "ord_fixture", propertyPin: pin })
    expect(first.ok).toBe(true)
    await expect(produceNeutralReport({ orderId: "ord_fixture", propertyPin: pin })).resolves.toEqual(first)
  })
})

test.each(["stage", "promote"] as const)("reconciles %s commit-then-timeout by exact readback", async phase => {
  const repo = new TestNeutralRepository()
  if (phase === "stage") repo.stageMode = "commit-timeout"; else repo.promoteMode = "commit-timeout"
  await withRuntimeFetch(async () => { expect((await produceNeutralReport({ orderId: `ord_${phase}`, propertyPin: pin })).ok).toBe(true) }, undefined, repo)
})

test("inactive runtime refuses before network access", async () => {
  const repo = new TestNeutralRepository(), uninstall = installNeutralTestRuntime(repo, false)
  const prior = globalThis.fetch, fetchSpy = jest.fn()
  ;(globalThis as any).fetch = fetchSpy
  try { await expect(produceNeutralReport({ orderId: "ord_off", propertyPin: pin })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_REPORT_INACTIVE" }); expect(fetchSpy).not.toHaveBeenCalled() }
  finally { uninstall(); (globalThis as any).fetch = prior }
})

test("activation is rechecked immediately before atomic promotion", async () => {
  const repo = new TestNeutralRepository()
  repo.afterStage = () => { (globalThis as any).__OT_NEUTRAL_REPORT_TEST_RUNTIME__ = { active: false, repository: repo } }
  await withRuntimeFetch(async () => {
    await expect(produceNeutralReport({ orderId: "ord_deactivated", propertyPin: pin })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_REPORT_INACTIVE" })
    expect(repo.quarantined.size).toBe(1)
  }, undefined, repo)
})

test("same order with a different PIN is refused by durable order binding before a second fetch", async () => {
  const repo = new TestNeutralRepository()
  await withRuntimeFetch(async () => {
    const first = await produceNeutralReport({ orderId: "ord_same", propertyPin: pin })
    expect(first.ok).toBe(true)
    const prior = globalThis.fetch, forbidden = jest.fn()
    ;(globalThis as any).fetch = forbidden
    try { await expect(produceNeutralReport({ orderId: "ord_same", propertyPin: other })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_REPLAY_CONFLICT" }); expect(forbidden).not.toHaveBeenCalled() }
    finally { (globalThis as any).fetch = prior }
    expect(repo.confirmed.size).toBe(1)
  }, undefined, repo)
})

test.each(["commit-timeout", "unknown", "conflict"] as const)("order binding handles %s fail-closed", async mode => {
  const repo = new TestNeutralRepository(); repo.orderReserveMode = mode
  await withRuntimeFetch(async () => {
    const result = await produceNeutralReport({ orderId: `ord_binding_${mode}`, propertyPin: pin })
    if (mode === "commit-timeout") expect(result.ok).toBe(true)
    else expect(result).toEqual({ ok: false, blocker: mode === "conflict" ? "NEUTRAL_REPLAY_CONFLICT" : "NEUTRAL_RESERVATION_UNKNOWN" })
  }, undefined, repo)
})

test("a CONFIRMED promote carrying a wrong receipt is reconciled only against exact durable receipt", async () => {
  const repo = new TestNeutralRepository(); repo.wrongPromoteReceipt = true
  await withRuntimeFetch(async () => { expect((await produceNeutralReport({ orderId: "ord_wrong_return", propertyPin: pin })).ok).toBe(true) }, undefined, repo)
})

const squash = (value: string) => value.replace(/\s+/g, "")
/** Reads drawn text back from PDF content streams, ignoring whitespace so line wrapping cannot hide a match. */
function pdfText(pdf: Buffer): string {
  const out: string[] = []
  for (const match of Array.from(pdf.toString("latin1").matchAll(/stream\r?\n([\s\S]*?)(?:\r?\n)?endstream/g))) {
    let content = match[1]
    try { content = inflateSync(Buffer.from(match[1], "latin1"), { finishFlush: constants.Z_SYNC_FLUSH }).toString("latin1") } catch { /* uncompressed stream */ }
    if (!/\bT[jJ]\b/.test(content)) continue
    for (const token of Array.from(content.matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>/g))) {
      out.push(token[2] !== undefined
        ? Buffer.from(squash(token[2]), "hex").toString("latin1")
        : token[1].replace(/\\([0-7]{1,3})/g, (_all, octal) => String.fromCharCode(parseInt(octal, 8))).replace(/\\([\s\S])/g, "$1"))
    }
  }
  return squash(out.join(""))
}
const sectionHeadings = ["1. SUBJECT PROPERTY - OFFICIAL RECORDS", "2. MATCHING FILTER", "3. MATCHING PROPERTIES AND VISIBLE ARITHMETIC", "4. OFFICIAL FILING WINDOW", "5. SOURCE RECEIPTS", "6. PROVENANCE MANIFEST"]

test("customer PDF is readable and private while the stored manifest stays complete", async () => {
  await withRuntimeFetch(async repo => {
    const orderId = "ord_private_reference_7731"
    const result = await produceNeutralReport({ orderId, propertyPin: pin })
    expect(result.ok).toBe(true); if (!result.ok) return
    const { write } = repo.confirmed.get(result.receipt.key)!
    const text = pdfText(write.pdf)
    expect(write.pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(2) // fixed one-match fixture must have no trailing blank page
    expect(text).toContain(squash("Your property report"))
    expect(text).not.toContain("================")
    const positions = ["HOW TO READ THIS REPORT", ...sectionHeadings].map(heading => text.indexOf(squash(heading)))
    expect(positions.every(position => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    for (const expected of [
      pin, other, "$30,000 / 1,200 sq ft = $25.00 per sq ft",
      "not a tax bill or tax rate", "not a market value or sale price", "not a savings estimate",
      "Report template: ot-neutral-records-report-pdf-csv/1.1.1", "Matching properties listed: 1",
    ]) expect(text).toContain(squash(expected))
    for (const forbidden of [orderId, "Order reference", "{\"", "orderId", "commercePolicyVersion", "strictQualificationAuthorized", "candidatePoolHashDomain", "No matching properties were found"])
      expect(text).not.toContain(squash(forbidden))
    const manifest = JSON.parse(write.manifestJson)
    expect(manifest).toEqual(expect.objectContaining({
      orderId, subjectPin: pin, templateVersion: "ot-neutral-records-report-pdf-csv/1.1.1", strictQualificationAuthorized: false,
      commercePolicyVersion: expect.any(String), candidatePoolHashDomain: expect.any(String), rejectedByReason: expect.any(Object),
      subjectProration: expect.any(Object), sources: expect.any(Array), matchingPropertyCount: 1,
    }))
  })
})

test.each([
  [30006, 1200, "25.01", "25.0050"],
  [30018, 1200, "25.02", "25.0150"],
  [30031, 1201, "25.00", "25.0050"], // 25.00499...: rounding the 4-decimal figure again would wrongly give 25.01
  [1, 20000, "0.00", "0.0001"],
  [30000, 1200.5, "24.99", "24.9896"],
  [0, 1200, "0.00", "0.0000"],
] as const)("exact half-up rate for %p / %p is %p and %p", (assessed, sqft, two, four) => {
  expect(assessedPerSqftDisplay(assessed, sqft, 2)).toBe(two)
  expect(assessedPerSqftDisplay(assessed, sqft, 4)).toBe(four)
})

test.each([
  [30006, 1200, "25.01", "25.0050"],
  [30018, 1200, "25.02", "25.0150"],
  [30031, 1201, "25.00", "25.0050"],
] as const)("PDF subject, PDF match and CSV show exact rates for %p / %p", async (assessed, sqft, two, four) => {
  await withRuntimeFetch(async repo => {
    const result = await produceNeutralReport({ orderId: "ord_exact_rates", propertyPin: pin })
    expect(result.ok).toBe(true); if (!result.ok) return
    const { write } = repo.confirmed.get(result.receipt.key)!
    const text = pdfText(write.pdf)
    for (const expected of [
      `$${assessed.toLocaleString("en-US")} / ${sqft.toLocaleString("en-US")} sq ft = $${two} per sq ft`,
      `Match 1 of 1: PIN ${other}`, "Year built 1950", `$${assessed} / ${sqft} = $${two} per sq ft`,
      "rounded half up",
    ]) expect(text).toContain(squash(expected))
    expect(write.csv.toString()).toContain(`"${sqft}","1950","${assessed}","${four}"`)
  }, (url, response) => {
    const patch = url.includes("x54s-btds") ? { char_bldg_sf: String(sqft) } : url.includes("uzyt-m557") ? { mailed_tot: String(assessed) } : null
    return patch ? fake(JSON.stringify((countyRows(url) as Array<Record<string, unknown>>).map(row => ({ ...row, ...patch }))), url, "application/json; charset=utf-8") : response
  })
})

test("a zero subject assessment is still refused", async () => {
  await withRuntimeFetch(async repo => {
    expect((await produceNeutralReport({ orderId: "ord_zero_assessment", propertyPin: pin })).ok).toBe(false)
    expect(repo.confirmed.size).toBe(0)
  }, (url, response) => url.includes("uzyt-m557")
    ? fake(JSON.stringify((countyRows(url) as Array<Record<string, unknown>>).map(row => row.pin === pin ? { ...row, mailed_tot: "0" } : row)), url, "application/json; charset=utf-8")
    : response)
})

test("validated zero-match result is explained in the PDF and leaves a header-only CSV", async () => {
  await withRuntimeFetch(async repo => {
    const result = await produceNeutralReport({ orderId: "ord_zero_matches", propertyPin: pin })
    expect(result.ok).toBe(true); if (!result.ok) return
    const { write } = repo.confirmed.get(result.receipt.key)!
    expect(JSON.parse(write.manifestJson).matchingPropertyCount).toBe(0)
    const text = pdfText(write.pdf)
    expect(text).toContain(squash("No matching properties were found."))
    expect(text).toContain(squash("Matching properties listed: 0"))
    expect(text).toContain(squash("rounded half up"))
    expect(text).not.toContain(squash("Match 1 of"))
    for (const heading of sectionHeadings) expect(text).toContain(squash(heading))
    expect(write.csv.toString().trim().split("\r\n")).toHaveLength(1)
  }, (url, response) => url.includes("x54s-btds")
    ? fake(JSON.stringify((countyRows(url) as Array<Record<string, unknown>>).map(row => row.pin === other ? { ...row, char_bldg_sf: "2400" } : row)), url, "application/json; charset=utf-8")
    : response)
})

test.each([
  ["ot-neutral-records-report-pdf-csv/1.0.0", false],
  ["ot-neutral-records-report-pdf-csv/1.1.0", false],
  ["ot-neutral-records-report-pdf-csv/1.1.2", false],
  ["ot-neutral-records-report-pdf-csv/1.0.1", false],
  ["ot-neutral-records-report-pdf-csv/1.2.0", false],
  ["", false],
] as const)("stored template version %p replays: %p", async (templateVersion, accepted) => {
  await withRuntimeFetch(async repo => {
    const input = { orderId: "ord_template_replay", propertyPin: pin }
    const first = await produceNeutralReport(input)
    expect(first.ok).toBe(true); if (!first.ok) return
    const key = first.receipt.key, stored = repo.confirmed.get(key)!
    const manifestJson = JSON.stringify({ ...JSON.parse(stored.write.manifestJson), templateVersion })
    const receipt = { ...stored.receipt, manifestSha256: createHash("sha256").update(manifestJson).digest("hex") }
    repo.confirmed.set(key, { write: { ...stored.write, manifestJson }, receipt })
    const forbidden = jest.fn()
    ;(globalThis as any).fetch = forbidden
    await expect(produceNeutralReport(input)).resolves.toEqual(accepted ? { ok: true, receipt } : { ok: false, blocker: "NEUTRAL_REPLAY_CONFLICT" })
    expect(forbidden).not.toHaveBeenCalled()
    expect(repo.quarantined.has(key)).toBe(!accepted)
  })
})

test("legacy template bundle with altered PDF bytes still fails closed", async () => {
  await withRuntimeFetch(async repo => {
    const input = { orderId: "ord_legacy_tampered", propertyPin: pin }
    const first = await produceNeutralReport(input)
    expect(first.ok).toBe(true); if (!first.ok) return
    const key = first.receipt.key, stored = repo.confirmed.get(key)!
    const manifestJson = JSON.stringify({ ...JSON.parse(stored.write.manifestJson), templateVersion: "ot-neutral-records-report-pdf-csv/1.0.0" })
    const pdf = Buffer.from(stored.write.pdf); pdf[0] ^= 1
    repo.confirmed.set(key, { write: { ...stored.write, manifestJson, pdf }, receipt: { ...stored.receipt, manifestSha256: createHash("sha256").update(manifestJson).digest("hex") } })
    await expect(produceNeutralReport(input)).resolves.toEqual({ ok: false, blocker: "NEUTRAL_REPLAY_CONFLICT" })
    expect(repo.quarantined.has(key)).toBe(true)
  })
})

test("commit-then-timeout with a wrong durable receipt quarantines and refuses", async () => {
  const repo = new TestNeutralRepository(); repo.promoteMode = "commit-timeout"; repo.wrongStoredReceipt = true
  await withRuntimeFetch(async () => {
    await expect(produceNeutralReport({ orderId: "ord_wrong_durable", propertyPin: pin })).resolves.toEqual({ ok: false, blocker: "NEUTRAL_PROMOTE_UNKNOWN" })
    expect(repo.quarantined.size).toBe(1)
  }, undefined, repo)
})
