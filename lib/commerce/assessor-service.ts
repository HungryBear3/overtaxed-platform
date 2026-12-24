/** Offline decision only. Never a checkout grant, send instruction or filing authority.
 * Inputs must be resolved by trusted adapters, not supplied by a browser. */
type Scope = {pin:string; ownerRef:string; year:number; stage:"assessor"|"bor"}
export type ServiceReview = Scope & {
  activeMonitoring:boolean; verifiedRecipient:boolean; reminder:"none"|"sent"|"in-flight"|"unknown"
  filing:"none"|"in-flight"|"unknown"|"filed"
  window:"verified-open"|"closed"|"unverified"; eligible:boolean; practitionerVerified:boolean; capacity:boolean
  authorization:(Scope & {valid:boolean}) | null
  payment:(Scope & {status:"settled"|"reversed"|"unknown"; cents:number; currency:string; recurring:boolean; priorServiceComplete:boolean}) | null
}
export function assessService(s:ServiceReview) {
  const stop = (action:"hold"|"complete"|"reconcile"|"manual-filing-review") => ({action,remind:false})
  if(s.stage!=="assessor" || !/^\d{14}$/.test(s.pin) || !s.ownerRef.trim() || !Number.isSafeInteger(s.year) || s.year<2026) return stop("hold")
  if(s.filing!=="none") return stop(s.filing==="filed"?"complete":"reconcile")
  if(s.window!=="verified-open" || s.eligible!==true || s.practitionerVerified!==true || s.capacity!==true) return stop("hold")
  const same = (e:Scope) => e.stage===s.stage && e.pin===s.pin && e.ownerRef===s.ownerRef
  const p=s.payment
  if(p && (!same(p) || p.status!=="settled" || p.recurring!==false || p.cents!==14900 || p.currency!=="usd" ||
    !Number.isSafeInteger(p.year) || p.year<2026 || p.year>s.year || (p.year<s.year && p.priorServiceComplete!==true))) return stop("reconcile")
  const remind=s.activeMonitoring===true && s.verifiedRecipient===true && s.reminder==="none"
  const a=s.authorization
  if(!a || !same(a) || a.year!==s.year || a.valid!==true) return {action:"request-new-authorization",remind}
  if(!p || p.year<s.year) return {action:"offer-one-time-149",remind}
  return stop(p.priorServiceComplete ? "reconcile" : "manual-filing-review")
}
