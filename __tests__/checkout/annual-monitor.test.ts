/** @jest-environment node */
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AnnualMonitor } from '@/lib/commerce/annual-monitor'
import type { ServiceReview } from '@/lib/commerce/assessor-service'

const scope = { pin:'14000000000000', ownerRef:'fixture-owner', year:2026, stage:'assessor' } as const
const paid: ServiceReview = { ...scope, activeMonitoring:false, verifiedRecipient:true, reminder:'none', filing:'none', window:'verified-open', eligible:true, practitionerVerified:true, capacity:true, authorization:{...scope,valid:true}, payment:{...scope,status:'settled',cents:14900,currency:'usd',recurring:false,priorServiceComplete:false} }
const future = (patch: Partial<ServiceReview> = {}): ServiceReview => ({...paid, year:2027, payment:{...paid.payment!,priorServiceComplete:true}, ...patch})
let dir:string, path:string, monitor:AnnualMonitor
beforeEach(()=>{ dir=mkdtempSync(join(tmpdir(),'annual-monitor-')); path=join(dir,'ledger.jsonl'); monitor=AnnualMonitor.create(path) })
afterEach(()=>rmSync(dir,{recursive:true,force:true}))

test('default is off, explicit premium opt-in persists across reopen',()=>{
  expect(monitor.check(future())).toMatchObject({action:'hold',remind:false})
  expect(()=>monitor.optIn(paid,false)).toThrow()
  monitor.optIn(paid,true)
  expect(new AnnualMonitor(path).check(future())).toMatchObject({action:'request-new-authorization',remind:true})
})
test.each([{cents:6900},{recurring:true},{status:'unknown'},{year:2025}] )('reject nonpremium or mismatched purchase %j',patch=>{
  expect(()=>monitor.optIn({...paid,payment:{...paid.payment!,...patch} as ServiceReview['payment']},true)).toThrow()
})
test('unsubscribe survives reopen and re-opt-in never resets deduplication',()=>{
  monitor.optIn(paid,true)
  expect(monitor.reserve(future()).reserved).toBe(true)
  monitor.unsubscribe(scope)
  expect(new AnnualMonitor(path).check(future()).remind).toBe(false)
  monitor.optIn(paid,true)
  expect(monitor.reserve(future()).reserved).toBe(false)
})
test('fresh year authorization and one-time purchase are required; no automatic filing',()=>{
  monitor.optIn(paid,true)
  const authorized=future({authorization:{...scope,year:2027,valid:true}})
  expect(monitor.check(authorized).action).toBe('offer-one-time-149')
  expect(monitor.check({...authorized,payment:{...paid.payment!,year:2027}})).toMatchObject({action:'manual-filing-review',remind:false})
})
test.each([{window:'unverified'},{window:'closed'},{eligible:false},{capacity:false},{practitionerVerified:false},{verifiedRecipient:false},{filing:'unknown'},{stage:'bor'}] as const)('fresh eligibility gate suppresses reminder %j',patch=>{
  monitor.optIn(paid,true)
  expect(monitor.reserve(future(patch)).reserved).toBe(false)
})
test('caller cannot force consent or erase durable in-flight claim',()=>{
  expect(monitor.reserve(future({activeMonitoring:true})).reserved).toBe(false)
  monitor.optIn(paid,true)
  expect(monitor.reserve(future()).reserved).toBe(true)
  expect(new AnnualMonitor(path).reserve(future({reminder:'none'})).reserved).toBe(false)
})
test('sent and uncertain outcomes stay held; other year remains separate',()=>{
  monitor.optIn(paid,true)
  const first=monitor.reserve(future())
  expect(first.reserved).toBe(true)
  monitor.recordOutcome(future(),'unknown')
  expect(()=>monitor.recordOutcome(future(),'sent')).toThrow()
  expect(new AnnualMonitor(path).reserve(future()).reserved).toBe(false)
  expect(monitor.reserve(future({year:2028})).reserved).toBe(true)
  monitor.recordOutcome(future({year:2028}),'sent')
  expect(new AnnualMonitor(path).reserve(future({year:2028})).reserved).toBe(false)
})
test('scope isolation and outcome without reservation fail closed',()=>{
  monitor.optIn(paid,true)
  expect(monitor.reserve(future({ownerRef:'another-owner'})).reserved).toBe(false)
  expect(()=>monitor.recordOutcome(future(),'sent')).toThrow()
})
test('two queued callers using reopened stores yield only one durable reservation',async()=>{
  monitor.optIn(paid,true)
  const results=await Promise.all([monitor,new AnnualMonitor(path)].map(m=>Promise.resolve().then(()=>m.reserve(future()))))
  expect(results.filter(r=>r.reserved)).toHaveLength(1)
})
test('existing lock, truncated ledger and absent ledger fail closed',()=>{
  writeFileSync(path+'.lock','operator hold')
  expect(()=>monitor.check(future())).toThrow()
  rmSync(path+'.lock')
  appendFileSync(path,'{"partial":')
  expect(()=>monitor.check(future())).toThrow()
  expect(()=>new AnnualMonitor(join(dir,'missing')).check(future())).toThrow()
})
test('create never overwrites existing durable state',()=>{
  monitor.optIn(paid,true)
  expect(()=>AnnualMonitor.create(path)).toThrow()
  expect(new AnnualMonitor(path).check(future()).remind).toBe(true)
})
