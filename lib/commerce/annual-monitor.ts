/** Server-only OFFLINE prototype. No provider, billing, filing, or send capability.
 * All review/consent/identity inputs require trusted server adapters. A boolean is
 * not authentication: do not expose this class directly to request JSON.
 *
 * Local ledger only: private, exclusively owned local filesystem (not NFS).
 * Every operation locks, rereads and fsyncs an append-only snapshot. A crash or
 * uncertain write leaves a lock: stop for operator reconciliation, never expire
 * it or automatically retry a reservation. Missing/corrupt history fails closed.
 * No production multi-host storage, scheduler, routes or email integration here.
 */
import { openSync, closeSync, fsyncSync, writeSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { assessService, type ServiceReview } from './assessor-service'
import { annualInformation, isAnnualInformationOnly, resolveAnnualPilotReview } from './annual-pilot-boundary'

const scopeSchema = z.object({
  pin:z.string().regex(/^\d{14}$/), ownerRef:z.string().min(1).refine(v=>v.trim()===v),
  year:z.number().int().min(2026).max(9999), stage:z.enum(['assessor','bor']),
}).strict()
const reminderSchema = z.enum(['none','in-flight','unknown','sent'])
const reviewSchema = scopeSchema.extend({
  activeMonitoring:z.boolean(), verifiedRecipient:z.boolean(), reminder:reminderSchema,
  filing:z.enum(['none','in-flight','unknown','filed']),
  window:z.enum(['verified-open','closed','unverified']), eligible:z.boolean(),
  practitionerVerified:z.boolean(), capacity:z.boolean(),
  authorization:scopeSchema.extend({valid:z.boolean()}).nullable(),
  payment:scopeSchema.extend({status:z.enum(['settled','reversed','unknown']),cents:z.number().int(),currency:z.string(),recurring:z.boolean(),priorServiceComplete:z.boolean()}).nullable(),
})
const actionSchema=z.enum(['hold','complete','reconcile','manual-filing-review','request-new-authorization','offer-one-time-149'])
const entrySchema=z.object({
  pin:z.string().regex(/^\d{14}$/),ownerRef:z.string().min(1),
  active:z.boolean(),enrolledYear:z.number().int().min(2026).max(9999),
  years:z.array(z.object({year:z.number().int().min(2026).max(9999),reminder:reminderSchema,
    action:actionSchema,remind:z.boolean()}).strict()),
}).strict()
const ledgerSchema=z.object({version:z.literal(1),revision:z.number().int().nonnegative(),entries:z.array(entrySchema)}).strict()
type Ledger=z.infer<typeof ledgerSchema>
type Scope=Pick<ServiceReview,'ownerRef'|'pin'|'year'|'stage'>
type Decision=ReturnType<typeof assessService>

function syncDirectory(path:string) {
  const fd=openSync(dirname(path),'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function append(fd:number,state:Ledger) {
  const bytes=Buffer.from(JSON.stringify(state)+'\n')
  let offset=0
  while(offset<bytes.length) {
    const written=writeSync(fd,bytes,offset,bytes.length-offset)
    if(written===0) throw new Error('annual-monitor write hold')
    offset+=written
  }
  fsyncSync(fd)
}
function read(path:string):Ledger {
  const text=readFileSync(path,'utf8')
  if(!text.endsWith('\n')) throw new Error('annual-monitor history hold')
  const lines=text.slice(0,-1).split('\n')
  let last:Ledger|undefined
  for (let i=0;i<lines.length;i++) {
    const row=ledgerSchema.parse(JSON.parse(lines[i]))
    if(row.revision!==i) throw new Error('annual-monitor revision hold')
    const keys=row.entries.map(e=>JSON.stringify([e.ownerRef,e.pin]))
    if(new Set(keys).size!==keys.length || row.entries.some(e=>new Set(e.years.map(y=>y.year)).size!==e.years.length)) throw new Error('annual-monitor duplicate hold')
    last=row
  }
  if(!last) throw new Error('annual-monitor history hold')
  return last
}

export class AnnualMonitor {
  constructor(private readonly path:string) {}
  /** Only explicit bootstrap may create a new ledger. Never call on missing history. */
  static create(path:string):AnnualMonitor {
    const fd=openSync(path,'wx',0o600)
    try { append(fd,{version:1,revision:0,entries:[]}); syncDirectory(path) }
    finally { closeSync(fd) }
    return new AnnualMonitor(path)
  }
  private transaction<T>(operation:(state:Ledger)=>T):T {
    const lock=this.path+'.lock'
    const fd=openSync(lock,'wx',0o600)
    let committed=false
    try {
      fsyncSync(fd); syncDirectory(lock)
      const state=read(this.path)
      committed=true // A rejected pure operation has not touched durable history.
      const result=operation(state)
      state.revision++
      committed=false // From here onward any write uncertainty retains the lock.
      const out=openSync(this.path,'a')
      try { append(out,state) } finally { closeSync(out) }
      committed=true
      return result
    } finally {
      closeSync(fd)
      // Retain a lock on storage/history uncertainty; pure input refusal is safe.
      if(committed) { unlinkSync(lock); syncDirectory(lock) }
    }
  }
  optIn(input:ServiceReview,explicitConsent:boolean):void {
    const review=reviewSchema.parse(input)
    // No grant from a cheaper tier, prior year's payment, or unresolved filing.
    if(explicitConsent!==true || assessService(review).action!=='manual-filing-review') throw new Error('annual-monitor premium consent required')
    this.transaction(state=>{
      const old=state.entries.find(e=>e.ownerRef===review.ownerRef && e.pin===review.pin)
      if(old) old.active=true // Preserve all prior reservation/uncertainty history.
      else state.entries.push({ownerRef:review.ownerRef,pin:review.pin,active:true,enrolledYear:review.year,years:[]})
    })
  }
  /** Caller must authenticate the owner or verify a scoped unsubscribe token. */
  unsubscribe(input:Scope):void {
    const scope=scopeSchema.parse(input)
    if(scope.stage!=='assessor') throw new Error('annual-monitor scope hold')
    this.transaction(state=>{
      const entry=state.entries.find(e=>e.ownerRef===scope.ownerRef && e.pin===scope.pin)
      if(entry) entry.active=false
    })
  }
  private evaluate(state:Ledger,review:ServiceReview,reserve:boolean):Decision & {reserved:boolean} {
    const entry=state.entries.find(e=>e.ownerRef===review.ownerRef && e.pin===review.pin)
    const prior=entry?.years.find(y=>y.year===review.year)
    const reminder=prior && prior.reminder!=='none' ? prior.reminder : review.reminder
    const enabled=!!entry?.active && review.year>=entry.enrolledYear
    if(!enabled) return {action:'hold',remind:false,reserved:false}
    const decision=assessService({...review,activeMonitoring:enabled,reminder})
    const reserved=reserve && decision.remind
    if(entry && review.stage==='assessor') {
      const record={year:review.year,action:actionSchema.parse(decision.action),remind:decision.remind,reminder:reserved?'in-flight' as const:reminder}
      if(prior) Object.assign(prior,record)
      else entry.years.push(record)
    }
    return {...decision,reserved}
  }
  private decide(input:ServiceReview,reserve:boolean,context?:unknown):Decision & {reserved:boolean; information?:ReturnType<typeof annualInformation>} {
    const review=reviewSchema.parse(input)
    const held = {action:'hold' as const,remind:false,reserved:false}
    if(isAnnualInformationOnly(context)) return reserve ? held : {...held,information:annualInformation(review)}
    // A unique local refusal leaves history unchanged via transaction's pure-error path.
    // Storage errors are not converted into successful decisions or retry permission.
    const refusal = new Error('annual-monitor pilot hold')
    try {
      return this.transaction(state=>{
        const current=context===undefined ? review : resolveAnnualPilotReview(review,context)
        if(!current) throw refusal
        return this.evaluate(state,current,reserve)
      })
    } catch(error) {
      if(error===refusal) return held
      throw error
    }
  }
  /** Fresh year-specific evidence must be resolved on EVERY call, never copied
   * forward from last year's eligibility/window/authorization/payment.
   * Pass an explicit pilot context for bounded 2026 operations. Omission retains
   * the historical multi-year model, not pilot or production authority. */
  check(input:ServiceReview,context?:unknown):Decision & {reserved:boolean; information?:ReturnType<typeof annualInformation>} {
    return this.decide(input,false,context)
  }
  /** Durable offline reservation ONLY; not a transport instruction or approval.
   * An abandoned in-flight reservation suppresses retries forever until reviewed.
   * A future dispatcher must recheck consent/eligibility at its own send boundary. */
  reserve(input:ServiceReview,context?:unknown):Decision & {reserved:boolean} {
    return this.decide(input,true,context)
  }
  /** No retry/reset API. Unknown is terminal; sent requires a definite receipt. */
  recordOutcome(input:Scope,outcome:'sent'|'unknown'):void {
    const scope=scopeSchema.parse({pin:input.pin,ownerRef:input.ownerRef,year:input.year,stage:input.stage})
    if(scope.stage!=='assessor' || !['sent','unknown'].includes(outcome)) throw new Error('annual-monitor outcome hold')
    this.transaction(state=>{
      const row=state.entries.find(e=>e.ownerRef===scope.ownerRef && e.pin===scope.pin)?.years.find(y=>y.year===scope.year)
      if(!row || row.reminder!=='in-flight') throw new Error('annual-monitor outcome hold')
      row.reminder=outcome; row.remind=false
    })
  }
}
