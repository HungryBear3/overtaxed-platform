/** @jest-environment node */
// Synthetic fourfold expansion of the anonymized county test, with unique PINs.
jest.mock("server-only", () => ({}), { virtual: true })

import { candidatePoolSha256 } from "@/lib/fulfillment/t2-comparables"
import { readFreeComparison } from "@/lib/fulfillment-runtime/free-comparison"
import { COUNTY_DATASETS, parcelJoinRefusal } from "@/lib/fulfillment-runtime/t2-county-gateway"
import fixture from "../fixtures/free-check-authentic-pool.json"

type Row = Record<string, unknown>

const IDS = {
  universe: COUNTY_DATASETS.parcelUniverse.id,
  characteristics: COUNTY_DATASETS.characteristics.id,
  assessed: COUNTY_DATASETS.assessedValues.id,
  addresses: COUNTY_DATASETS.addresses.id,
}
const tables: Record<string, Row[]> = {
  [IDS.universe]: fixture.universe,
  [IDS.characteristics]: fixture.characteristics,
  [IDS.assessed]: fixture.assessed,
  [IDS.addresses]: fixture.addresses,
}
const EXTRA_COLUMNS = ["card", "mailed_land", "mailed_bldg"]

function respond(url: string, value: unknown): Response {
  const response = new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } })
  Object.defineProperty(response, "url", { value: url })
  return response
}

type Fault = (url: URL, rows: Row[]) => Row[]

function county(fault?: Fault) {
  const calls: string[] = []
  const fetcher = async (raw: string) => {
    calls.push(raw)
    const url = new URL(raw)
    const id = url.pathname.split("/").pop()!.replace(".json", "")
    if (url.pathname.startsWith("/api/views/")) {
      const dataset = Object.values(COUNTY_DATASETS).find((d) => d.id === id)!
      return respond(raw, {
        id,
        provenance: "official",
        rowsUpdatedAt: 1793552580,
        viewLastModified: 1793552580,
        tableId: 1,
        columns: [...dataset.select.split(","), ...EXTRA_COLUMNS].map((fieldName) => ({
          fieldName,
          dataTypeName: fieldName === "pin_is_multiland" ? "checkbox" : "text",
        })),
      })
    }
    const where = url.searchParams.get("$where") ?? ""
    const select = url.searchParams.get("$select") ?? ""
    if (select.startsWith("count(")) return respond(raw, [{ n: String(tables[id].length) }])
    const single = where.match(/pin='(\d{14})'/)?.[1]
    const listed = where.match(/pin in\(([^)]*)\)/)?.[1]
    let rows = tables[id]
    if (single) rows = rows.filter((row) => row.pin === single)
    else if (listed) rows = rows.filter((row) => listed.includes(`'${row.pin}'`))
    const offset = Number(url.searchParams.get("$offset") ?? 0)
    const limit = Number(url.searchParams.get("$limit") ?? 1000)
    const page = rows.slice(offset, offset + limit)
    return respond(raw, fault ? fault(url, page) : page)
  }
  return { fetcher, calls }
}


import { readFreePoolRuntime } from '@/lib/fulfillment-runtime/neutral-raw-gateway'
const original=global.fetch
afterEach(()=>{global.fetch=original})
for(const id of Object.keys(tables)) {
 const initial=tables[id];tables[id]=[0,1,2,3].flatMap(i=>initial.map(row=>({...row,pin:String(Number(row.pin)+1000*i)})))
}
test.each(['clean','duplicate','short','wrong-year','missing-first','epoch-drift'] as const)('bounded free-only page wave: %s',async mode=>{
 let active=0,peak=0,pagePeak=0,pages=0,epochs=0
 const {fetcher}=county((url,rows)=>{
  if(url.searchParams.get('$offset')!=='500'||!url.searchParams.get('$where')?.includes('starts_with'))return rows
  if(mode==='duplicate')return [tables[IDS.universe][499],...rows.slice(1)]
  if(mode==='short')return rows.slice(1)
  if(mode==='wrong-year')return [{...rows[0],year:'2025'},...rows.slice(1)]
  return rows
 })
 global.fetch=async request=>{
  const u=new URL(String(request)),page=!!u.searchParams.get('$where')?.includes('starts_with')&&!u.searchParams.get('$select')?.includes('count(')
  peak=Math.max(peak,++active);if(page)pagePeak=Math.max(pagePeak,++pages)
  try{await new Promise(r=>setTimeout(r,page&&!Number(u.searchParams.get('$offset'))?12:1));if(mode==='missing-first'&&page&&!Number(u.searchParams.get('$offset')))throw Error('fixture lost');const response=await fetcher(u.href);if(mode==='epoch-drift'&&u.pathname.includes('/api/views/')&&++epochs>4)return respond(u.href,{...await response.json(),rowsUpdatedAt:1793552581});return response}finally{active--;if(page)pages--}
 }
 const out=await readFreePoolRuntime({propertyPin:fixture.subjectPin,deadline:Date.now()+15000});expect(active).toBe(0);expect(peak).toBeLessThanOrEqual(6);expect(out.ok).toBe(mode==='clean');if(mode==='clean')expect(pagePeak).toBe(2)
})
