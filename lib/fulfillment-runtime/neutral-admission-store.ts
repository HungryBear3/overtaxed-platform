import "server-only"
import { computePropertyBindingFingerprint } from "@/lib/fulfillment/artifact-digest"
import { trustedPaymentAuthority } from "./payment-authority"
import { NEUTRAL_REPORT_COMMERCE_POLICY } from "@/lib/commerce/neutral-report-policy"
import { Prisma } from "@prisma/client"
import type { NeutralDbExecutor } from "./neutral-db-executor"
import type { NeutralOrderAuthority } from "./neutral-order-authority"
import { MAX_CAPTURE_BYTES, type AdmissionCapture } from "./neutral-admission-capture"

const CAPTURE_LIFETIME_MS = 86_400_000

type Deposit = AdmissionCapture["binding"] & {orderId:string;propertyPin:string;propertyAddress?:string;sourceContentSha256:string;deadlineIdentitySha256:string}
/** Must run within the reservation transaction. Throw, never commit a half-bound order. */
export async function bindCapture(tx:NeutralDbExecutor,id:string,input:Deposit,payload:AdmissionCapture["payload"]) {
  if (!input.propertyAddress?.trim()) throw new Error("Missing checkout address")
  // PIN-only reservation hashes authorize generation, not customer delivery.
  const binding=computePropertyBindingFingerprint({orderId:input.orderId,propertyPin:input.propertyPin,propertyAddress:input.propertyAddress})
  const serialized=JSON.stringify(payload)
  if(Buffer.byteLength(serialized)>MAX_CAPTURE_BYTES) throw new Error("Capture size")
  await tx.$executeRaw(Prisma.sql`INSERT INTO public.ot_admission_capture (reservation_id,admission_sha256,payload,delivery_binding)
    SELECT r.id,r.admission_sha256,${serialized},${binding} FROM public.ot_neutral_report_reservation r
    WHERE r.id=${id} AND r.order_id=${input.orderId} AND r.status='RESERVED' AND r.admission_sha256=${input.admissionSha256}
      AND r.data_evidence_sha256=${input.dataEvidenceSha256} AND r.deadline_evidence_sha256=${input.deadlineEvidenceSha256}
    ON CONFLICT DO NOTHING`)
  // Concurrent buyers/retries can acquire the same content at different instants.
  // The winner's bytes and timestamps remain authoritative. Never update on join.
  const rows=await tx.$queryRaw<{id:string;oldest:Date}[]>(Prisma.sql`SELECT r.id, LEAST(r.official_oldest_retrieved_at,r.deadline_retrieved_at) AS oldest FROM public.ot_neutral_report_reservation r
    JOIN public.ot_admission_capture c ON c.reservation_id=r.id AND c.admission_sha256=r.admission_sha256
    WHERE r.id=${id} AND r.order_id=${input.orderId} AND r.status='RESERVED'
      AND c.delivery_binding=${binding}
      AND r.source_content_sha256=${input.sourceContentSha256} AND r.deadline_identity_sha256=${input.deadlineIdentitySha256}
      AND LEAST(r.official_oldest_retrieved_at,r.deadline_retrieved_at) >= clock_timestamp() - ${CAPTURE_LIFETIME_MS} * interval '1 millisecond'
      AND (r.admission_sha256<>${input.admissionSha256} OR c.payload=${serialized})`)
  if(rows.length!==1 || !Number.isFinite(rows[0].oldest?.getTime())) throw new Error("Capture binding conflict")
  return rows[0].oldest.getTime()+CAPTURE_LIFETIME_MS
}
export async function readCapture(db: Pick<NeutralDbExecutor,"$queryRaw">,a:NeutralOrderAuthority) {
  const rows=await db.$queryRaw<{payload:string}[]>(Prisma.sql`SELECT c.payload FROM public.ot_admission_capture c
    JOIN public.ot_neutral_report_reservation r ON c.reservation_id=r.id AND c.admission_sha256=r.admission_sha256
    JOIN public.ot_neutral_runtime_order o ON o.id=r.order_id AND o."propertyPin"=${a.propertyPin}
    WHERE o.tier='T2' AND o.status='PAID' AND o."settledAmountCents"=6900 AND lower(o."settledCurrency")='usd'
      AND o."amountPaid"=69 AND o."checkoutAmountCents"=6900 AND lower(o."checkoutCurrency")='usd'
      AND o."checkoutPriceId"=r.checkout_price_id AND o."checkoutProductId"=r.checkout_product_id
      AND r.policy_version=${NEUTRAL_REPORT_COMMERCE_POLICY.version} AND o."eligibilitySnapshot"->>'policyVersion'=r.policy_version
      AND ${trustedPaymentAuthority("o",true)} AND r.id=${a.reservationId} AND r.order_id=${a.orderId} AND r.admission_sha256=${a.admissionSha256}
      AND r.data_evidence_sha256=${a.dataEvidenceSha256} AND r.deadline_evidence_sha256=${a.deadlineEvidenceSha256}
      AND r.paid_admitted_at IS NOT NULL AND r.status IN ('RESERVED','STAGED','PROMOTED')`)
  return rows.length===1 ? rows[0].payload : null
}
