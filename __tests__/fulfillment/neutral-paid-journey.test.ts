/** @jest-environment node */
import { readCapture } from "@/lib/fulfillment-runtime/neutral-admission-store"
import { exercisePaidDownload } from "@/tests/fixtures/neutral-paid-download.fixture"
import { Client } from "pg"
import { execFileSync } from "node:child_process"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createNeutralTransactionExecutor } from "@/lib/fulfillment-runtime/neutral-db-executor"
import { prismaNeutralReportRepository, reserveNeutralCheckoutOrder } from "@/lib/fulfillment-runtime/neutral-report-repository"
import { NEUTRAL_REPORT_COMMERCE_POLICY } from "@/lib/commerce/neutral-report-policy"

import { ASSESSOR_CONTEXT } from "@/lib/deadlines/assessor-calendar-context"
import { TOWNSHIPS } from "@/lib/townships"
import { loadNeutralCheckoutOfficialProperty, neutralDeadlineEvidence } from "@/lib/commerce/neutral-checkout-runtime"
import { resolveNeutralOrderAuthority } from "@/lib/fulfillment-runtime/neutral-order-authority"
import { produceNeutralReport } from "@/lib/fulfillment/neutral-report-content"
let mockDb:ReturnType<typeof createNeutralTransactionExecutor>
jest.mock("@/lib/fulfillment-runtime/neutral-db",()=>({neutralPrisma:()=>mockDb}))
const mockStore=new Map<string,Buffer>()
jest.mock("@vercel/blob",()=>({
  put:async(pathname:string,bytes:Buffer)=>{if(mockStore.has(pathname))throw Error('duplicate');mockStore.set(pathname,Buffer.from(bytes));return {pathname}},
  get:async(pathname:string)=>{const bytes=mockStore.get(pathname);return bytes?{statusCode:200,blob:{pathname},stream:new Response(new Uint8Array(bytes)).body}:null},
}))
const swapBlob=(pathname:string,bytes:Buffer|null)=>{
  const prior=mockStore.get(pathname)??null
  if(bytes)mockStore.set(pathname,Buffer.from(bytes));else mockStore.delete(pathname)
  return prior
}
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

test("sealed records → disposable PostgreSQL → synthetic settlement → private bundle → crash recovery",async()=>{
  const priorFetch=globalThis.fetch
  const root=mkdtempSync(join(tmpdir(),"otac-")), data=join(root,"pg")
  const client=new Client({host:root,port:45312,user:"postgres",database:"postgres"})
  let started=false
  const prior=process.env
  process.env={...prior,LC_ALL:"C",OT_NEUTRAL_REPORT_CHECKOUT_ENABLED:"true",OT_RECORDS_YEAR_ROUND:"true"}
  delete process.env.OT_NEUTRAL_TEST_RUNTIME_URL
  try {
    execFileSync("initdb",["-D",data,"-A","trust","-U","postgres"],{stdio:"ignore"})
    execFileSync("pg_ctl",["-D",data,"-o",`-F -h '' -k ${root} -p 45312`,"-l",join(root,"pg.log"),"-w","start"],{stdio:"ignore"})
    started=true
    await client.connect()
    await client.query(`CREATE ROLE ot_neutral_runtime NOLOGIN; CREATE ROLE anon NOLOGIN;
      CREATE TABLE ot_order(id text primary key, "propertyPin" text,tier text,status text,"checkoutPriceId" text,"checkoutProductId" text,"stripeSessionId" text,"amountPaid" int,"checkoutAmountCents" int,"checkoutCurrency" text,"eligibilitySnapshot" jsonb);
      ALTER TABLE ot_order ADD COLUMN "settledAmountCents" integer, ADD COLUMN "settledCurrency" text;
      CREATE TABLE ot_neutral_runtime_payment_binding(order_id text,session_id text,payment_intent text);
      CREATE TABLE ot_neutral_runtime_settlement_reversal(payment_intent text);
      GRANT SELECT ON ot_neutral_runtime_payment_binding,ot_neutral_runtime_settlement_reversal TO ot_neutral_runtime;
      CREATE VIEW ot_neutral_runtime_order AS SELECT * FROM ot_order;`)
    const original=readFileSync("prisma/migrations/20260915143000_add_ot_neutral_report_repository/migration.sql","utf8")

    await client.query(original.slice(0,original.indexOf('GRANT SELECT ("id"'))+original.slice(original.indexOf('CREATE POLICY "ot_neutral_runtime_reservations"')))
    await client.query('GRANT SELECT ON ot_neutral_runtime_order TO ot_neutral_runtime')
    await client.query(readFileSync("prisma/qualification/ot-admission-capture.sql","utf8"))
    process.env.OT_NEUTRAL_REPORT_PRIVATE_STORAGE_ENABLED="true"
    // Freeze only the disposable SQL freshness clock alongside the JS calendar.
    await client.query(`CREATE SCHEMA fixture; GRANT USAGE ON SCHEMA fixture TO ot_neutral_runtime;
      CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz LANGUAGE sql AS $$SELECT current_setting('fixture.instant')::timestamptz$$;
      SET search_path=fixture,pg_catalog,public`)
    mockDb=createNeutralTransactionExecutor(client)
    jest.useFakeTimers({doNotFake:['nextTick','setImmediate','setTimeout','clearTimeout','queueMicrotask','performance']})
    for(const [day,status] of [['2026-08-31','upcoming'],['2026-09-15','open'],['2026-10-01','closed']]){
      const instant=`${day}T15:00:00.000Z`, orderId=`test_${status}`
      jest.setSystemTime(new Date(instant))
      await client.query("SELECT set_config('fixture.instant',$1,false)",[instant])
      await client.query(`INSERT INTO ot_order VALUES ($1,$2,'T2','CHECKOUT_PENDING','price_test','prod_test',NULL,0,6900,'usd',$3)`,[orderId,pin,{policyVersion:NEUTRAL_REPORT_COMMERCE_POLICY.version}])
      globalThis.fetch=async url=>String(url).includes('assessment-calendar')?fake(calendarHtml(),String(url),'text/html; charset=utf-8'):fake(JSON.stringify(countyRows(String(url))),String(url),'application/json; charset=utf-8')
      const window={pin,townshipKey:'lake',status,closeDate:'2026-09-24',sourceUrl:'https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines',retrievedAt:instant}
      const official=await loadNeutralCheckoutOfficialProperty(pin,window)
      if(!official)throw Error('missing checkout capture: '+status)
      const {capture,sourceContentSha256,officialRetrievedAt,officialOldestRetrievedAt}=official
      const noFetch=jest.fn(async()=>{throw Error('reacquisition')});globalThis.fetch=noFetch
      await client.query('BEGIN; SET LOCAL ROLE ot_neutral_runtime')
      const reserve=await reserveNeutralCheckoutOrder({orderId,propertyPin:pin,propertyAddress:"100 Example Street",...capture.binding,capture:capture.payload,sourceContentSha256,officialRetrievedAt,officialOldestRetrievedAt,deadlineIdentitySha256:neutralDeadlineEvidence(window)!.identitySha256,deadlineRetrievedAt:capture.payload.calendar.at},{db:mockDb})
      expect(reserve.ok).toBe(true)
      await client.query('COMMIT')
      await client.query(`UPDATE ot_order SET status='PAID',"stripeSessionId"=$2,"settledAmountCents"=6900,"settledCurrency"='usd',"amountPaid"=69 WHERE id=$1`,[orderId,'session_'+status])
      await client.query(`INSERT INTO ot_neutral_runtime_payment_binding VALUES ($1,$2,$3)`,[orderId,'session_'+status,'pi_'+status])
      await client.query('BEGIN; SET LOCAL ROLE ot_neutral_runtime')
      jest.advanceTimersByTime(60000)
      const authority=await resolveNeutralOrderAuthority(orderId)
      if(!authority)throw Error('no authority')
      const admission={authority,read:()=>readCapture(mockDb,authority)}
      const input={orderId,propertyPin:pin},repository=prismaNeutralReportRepository
      const interrupted=await produceNeutralReport(input,{active:true,admission,repository:{...repository,promote:async()=>({outcome:'UNKNOWN' as const})}})
      expect(interrupted).toMatchObject({ok:false,blocker:'NEUTRAL_PROMOTE_UNKNOWN'})
      await client.query('COMMIT; BEGIN; SET LOCAL ROLE ot_neutral_runtime')
      const before=mockStore.size
      const generated=await produceNeutralReport(input,{active:true,admission,repository})
      expect(generated).toMatchObject({ok:true,receipt:{dataEvidenceSha256:capture.binding.dataEvidenceSha256,deadlineEvidenceSha256:capture.binding.deadlineEvidenceSha256}})
      if(!generated.ok)throw Error('no report')
      const stored=await repository.readConfirmed(generated.receipt.key)
      expect(stored?.write.deadline).toMatchObject({status})
      expect(stored?.write.pdf.subarray(0,4).toString()).toBe('%PDF')
      expect(stored?.write.csv.length).toBeGreaterThan(0)
      expect(mockStore.size).toBe(before);expect(noFetch).not.toHaveBeenCalled()
      await client.query('COMMIT')
      if(!stored)throw Error('no confirmed bundle')
      await exercisePaidDownload(client,orderId,pin,stored.write,generated.receipt,swapBlob)
      expect(noFetch).not.toHaveBeenCalled()
    }
  }catch(error){
    if(!started) throw new Error(readFileSync(join(root,"pg.log"),"utf8"))
    throw error
  }finally{
    jest.useRealTimers();globalThis.fetch=priorFetch;process.env=prior
    await client.end()
    if(started) execFileSync("pg_ctl",["-D",data,"-m","fast","-w","stop"],{stdio:"ignore"})
    rmSync(root,{recursive:true,force:true})
  }
},30000)