import "server-only"
import { createHash } from "node:crypto"
import { NEUTRAL_REPORT_COMMERCE_POLICY } from "@/lib/commerce/neutral-report-policy"
import { replayPaidPages, verifyAndCopyNeutralEvidence, type NeutralRawEvidence } from "./neutral-raw-gateway"
import { parseNeutralOfficialCalendar, verifyAndCopyNeutralDeadlineEvidence, type NeutralDeadlineRawEvidence } from "./neutral-deadline-gateway"
import type { NeutralOrderAuthority } from "./neutral-order-authority"

export const MAX_CAPTURE_BYTES = 46_000_000
export type AdmissionReader = { authority: NeutralOrderAuthority; read: () => Promise<string|null> }
export type PurchaseWindow = {pin:string; townshipKey:string|null; status:string; closeDate:string|null; sourceUrl:string|null}
function binding(pin:string, data:string, deadline:string) {
  const value={pin,policy:NEUTRAL_REPORT_COMMERCE_POLICY.version,data,deadline}
  return {dataEvidenceSha256:data,deadlineEvidenceSha256:deadline,
    admissionSha256:createHash("sha256").update(JSON.stringify(value)).digest("hex")}
}
export function captureAdmission(raw:NeutralRawEvidence, calendar:NeutralDeadlineRawEvidence, window:PurchaseWindow) {
  const d=calendar.deadline
  if (window.pin!==raw.subject.pin || d.townshipKey!==window.townshipKey || d.status!==window.status ||
      d.closeDate!==window.closeDate || d.sourceUrl!==window.sourceUrl || !d.retrievedAt) return null
  const pages=verifyAndCopyNeutralEvidence(raw), bytes=verifyAndCopyNeutralDeadlineEvidence(calendar)
  if (!pages || !bytes) return null
  const payload={version:1, pages:pages.map(p=>({at:p.receipt.retrievedAt, bytes:p.bytes.toString("base64")})),
    calendar:{at:d.retrievedAt,bytes:bytes.toString("base64")}}
  if (Buffer.byteLength(JSON.stringify(payload))>MAX_CAPTURE_BYTES) return null
  return {payload,binding:binding(window.pin,raw.dataEvidenceSha256,calendar.deadlineEvidenceSha256)}
}
export type AdmissionCapture = NonNullable<ReturnType<typeof captureAdmission>>
export async function reopenAdmission(reader:AdmissionReader,orderId:string,pin:string) {
  try {
    const a=reader.authority
    if(a.orderId!==orderId || a.propertyPin!==pin || !a.reservationId ||
        binding(pin,a.dataEvidenceSha256,a.deadlineEvidenceSha256).admissionSha256!==a.admissionSha256) return null
    const saved=await reader.read()
    if(!saved || Buffer.byteLength(saved)>MAX_CAPTURE_BYTES) return null
    const payload=JSON.parse(saved) as AdmissionCapture["payload"]
    if(payload.version!==1 || typeof payload.calendar.bytes!=="string" || payload.calendar.bytes.length>2_666_668) return null
    const now=Date.now(), at=payload.calendar.at, ms=Date.parse(at)
    if(!Number.isFinite(ms) || new Date(ms).toISOString()!==at || ms>now || now-ms>86400000) return null
    const raw=await replayPaidPages(pin,payload.pages,a.dataEvidenceSha256,now)
    if(!raw) return null
    const sourceBytes=Buffer.from(payload.calendar.bytes,"base64")
    if(sourceBytes.toString("base64")!==payload.calendar.bytes) return null
    const calendar=parseNeutralOfficialCalendar({subjectPin:pin,subjectTownship:raw.subject.township,sourceBytes,retrievedAt:at,evaluatedAt:at})
    if(!calendar.ok || calendar.evidence.deadlineEvidenceSha256!==a.deadlineEvidenceSha256) return null
    return {raw,calendar:calendar.evidence}
  } catch {return null}
}
