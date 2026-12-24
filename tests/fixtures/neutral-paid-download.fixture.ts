// Called only inside the disposable PostgreSQL journey fixture. No external adapters.
import { randomBytes } from 'node:crypto'
import type { Client } from 'pg'
import { createNeutralTransactionExecutor } from '@/lib/fulfillment-runtime/neutral-db-executor'
import { createPrismaPacketDownloadStore } from '@/lib/fulfillment-runtime/packet-download-store'
import { readT2PacketForCapability } from '@/lib/fulfillment-runtime/packet-download'
import { computeArtifactSha256, computePropertyBindingFingerprint } from '@/lib/fulfillment/artifact-digest'
import { hashPacketDownloadCapability } from '@/lib/fulfillment/packet-download'
import { createNeutralCustomerZip, neutralCustomerZipLocator } from '@/lib/fulfillment/neutral-customer-zip'
import { openNeutralQaReview, decideNeutralQaReview } from '@/lib/fulfillment-runtime/neutral-qa-store'
import { readNeutralOperatorArtifact } from '@/lib/fulfillment-runtime/neutral-operator-read-store'
import { promoteApprovedNeutralCustomerZip } from '@/lib/fulfillment-runtime/neutral-customer-promotion'
import { readNeutralBundle } from '@/lib/fulfillment-runtime/neutral-report-storage'
import { readNeutralCustomerZip, writeNeutralCustomerZip } from '@/lib/fulfillment-runtime/neutral-customer-zip-storage'
import { claimNeutralRefund, recordNeutralRefundReceipt, verifyNeutralRefundReceipt } from '@/lib/fulfillment-runtime/neutral-refund-store'
import type { NeutralReportWrite, NeutralReportReceipt } from '@/lib/fulfillment/neutral-report-content'

// Fixture-only ancillary schema, not migration or grant parity. The reservation,
// generated report, settlement binding and reversal are the journey's own rows.
export async function exercisePaidDownload(client:Client, orderId:string, propertyPin:string, report:NeutralReportWrite, receipt:NeutralReportReceipt,
  // Replaces (or, with null, removes) an object in the caller's private SDK fake and returns the prior bytes.
  swapBlob:(pathname:string,bytes:Buffer|null)=>Buffer|null) {
  const propertyAddress='100 Example Street'
  const fingerprint=computePropertyBindingFingerprint({orderId,propertyPin,propertyAddress})
  const bytes=createNeutralCustomerZip(report)
  const sha=computeArtifactSha256(bytes), locator=neutralCustomerZipLocator(sha)
  expect(computeArtifactSha256(report.pdf)).toBe(receipt.pdfSha256)
  expect(computeArtifactSha256(report.csv)).toBe(receipt.csvSha256)
  const fixtureEnv=process.env
  process.env={...fixtureEnv,OT_NEUTRAL_DELIVERY_ENABLED:'true',OT_T2_PACKET_DOWNLOAD_ENABLED:'true',
    OT_NEUTRAL_QA_ENABLED:'true',OT_NEUTRAL_OPERATOR_READ_ENABLED:'true',OT_NEUTRAL_CUSTOMER_ZIP_PROMOTION_ENABLED:'true',
    OT_NEUTRAL_CUSTOMER_ZIP_STORAGE_ENABLED:'true',OT_NEUTRAL_REFUND_QUEUE_ENABLED:'true',OT_NEUTRAL_REFUND_VERIFICATION_ENABLED:'true'}
  try {
    await client.query(`BEGIN;
      CREATE TEMP VIEW ot_neutral_delivery_order AS SELECT o.*, '100 Example Street'::text AS "propertyAddress",
        EXISTS(SELECT 1 FROM ot_neutral_runtime_payment_binding b WHERE b.order_id=o.id AND b.session_id=o."stripeSessionId"
        AND NOT EXISTS(SELECT 1 FROM ot_neutral_runtime_settlement_reversal v WHERE v.payment_intent=b.payment_intent)) AS "paymentAuthoritative" FROM ot_order o;
      ALTER TABLE ot_neutral_report_reservation ADD COLUMN customer_zip_sha256 text, ADD COLUMN customer_zip_byte_size int, ADD COLUMN customer_zip_locator text, ADD COLUMN customer_zip_media_type text, ADD COLUMN customer_zip_filename text;
      CREATE TEMP TABLE ot_fulfillment(id text PRIMARY KEY,order_id text,kind text,status text,updated_at timestamptz,attempt_count int default 0,unique(order_id,kind));
      CREATE TEMP TABLE ot_fulfillment_artifact(id text PRIMARY KEY,fulfillment_id text,version int,artifact_sha256 text,byte_size int,storage_locator text,source_order_id text,property_binding_fingerprint text,template_version text,generator_version text,generated_at timestamptz);
      CREATE TYPE pg_temp."OTNeutralQaStatus" AS ENUM ('IN_REVIEW','APPROVED','REFUND_REQUIRED','HELD','REJECTED','PENDING');
      CREATE TEMP TABLE ot_neutral_qa_review(id text PRIMARY KEY,reservation_id text UNIQUE,fulfillment_id text,order_id text,status pg_temp."OTNeutralQaStatus",customer_artifact_sha256 text,artifact_sha256 text,property_binding_fingerprint text,policy_version text,reviewer_key text,reviewer_week_start date,started_at timestamptz,evidence_digest_sha256 text,payment_binding_sha256 text,updated_at timestamptz,minutes_spent int,reason_code text,decided_at timestamptz);
      CREATE TEMP TABLE ot_neutral_manual_delivery(reservation_id text,status text);
      CREATE TEMP TABLE ot_neutral_operator_artifact_read(id text,reservation_id text,order_id text,actor_key text,purpose text,artifact_kind text,sha256 text,reservation_bundle_sha256 text,byte_size int,served_at timestamptz DEFAULT fixture.clock_timestamp());
      CREATE TEMP TABLE ot_neutral_customer_zip_attempt(id text,reservation_id text,zip_sha256 text,byte_size int,storage_locator text,status text,reason_code text,observed_at timestamptz,unique(reservation_id,zip_sha256));
      CREATE TEMP TABLE ot_neutral_refund_work(id text PRIMARY KEY,qa_review_id text UNIQUE,order_id text,status text,reason_code text,payment_binding_sha256 text,artifact_sha256 text,updated_at timestamptz,claimed_by text,claimed_at timestamptz,provider_attempt_key text,provider_receipt_id text,provider_receipt_sha256 text,provider_lookup_attempts int DEFAULT 0,last_provider_lookup_at timestamptz,last_provider_lookup_result text,verification_reason text,verified_at timestamptz,confirmed_by text,confirmed_at timestamptz);
      CREATE TEMP TABLE ot_packet_download_capability(id text PRIMARY KEY,capability_hash text UNIQUE,fulfillment_id text,artifact_id text,artifact_version int,artifact_sha256 text,source_order_id text,property_binding_fingerprint text,issued_at timestamptz,expires_at timestamptz,max_uses int,use_count int,revoked_at timestamptz,last_used_at timestamptz,revoked_reason_code text);`)
    const row=(await client.query(`SELECT id,status,bundle_sha256,policy_version,pdf_sha256,csv_sha256 FROM ot_neutral_report_reservation WHERE order_id=$1`,[orderId])).rows[0]
    expect(row).toMatchObject({status:'PROMOTED',pdf_sha256:receipt.pdfSha256,csv_sha256:receipt.csvSha256})
    const db=createNeutralTransactionExecutor(client)
    const reviewerKey='admin:fixture'
    expect(await openNeutralQaReview({orderId,reviewerKey},{db})).toMatchObject({ok:true})
    const approve=(reviewer:string=reviewerKey)=>decideNeutralQaReview({orderId,reviewerKey:reviewer,decision:'approve',reasonCode:'QA_PASSED',minutesSpent:1},{db})
    expect(await approve()).toMatchObject({ok:false,blocker:'QA_READ_AUDIT_REQUIRED'})
    // Another operator's read attempt must not satisfy the assigned reviewer's read audit.
    await client.query('SAVEPOINT wrong_reviewer_case')
    await readNeutralOperatorArtifact({orderId,actorKey:'admin:other',artifactKind:'INTERNAL_PDF',expectedSha256:receipt.pdfSha256},{db})
    expect(await approve()).toMatchObject({ok:false,blocker:'QA_READ_AUDIT_REQUIRED'})
    expect(await approve('admin:other')).toMatchObject({ok:false})
    await client.query('ROLLBACK TO SAVEPOINT wrong_reviewer_case')
    // Alternate disposition on the same paid fixture; discard it before the approval branch.
    await client.query('SAVEPOINT refund_case')
    expect(await decideNeutralQaReview({orderId,reviewerKey,decision:'unavailable',reasonCode:'REPORT_INCOMPLETE',minutesSpent:1},{db})).toMatchObject({status:'REFUND_REQUIRED',refundInitiated:false})
    const {id,payment_intent}=(await client.query(`SELECT w.id,b.payment_intent FROM ot_neutral_refund_work w JOIN ot_neutral_runtime_payment_binding b ON b.order_id=w.order_id WHERE w.order_id=$1`,[orderId])).rows[0]
    const actor='admin:fixture'
    const claim=await claimNeutralRefund({id,actor},{db})
    expect(claim).toMatchObject({ok:true,refundInitiated:false})
    expect(await claimNeutralRefund({id,actor},{db})).toEqual(claim)
    expect(await claimNeutralRefund({id,actor:'admin:other'},{db})).toMatchObject({ok:false})
    expect(await recordNeutralRefundReceipt({id,actor,providerReceiptId:'re_fixture1234'},{db})).toMatchObject({ok:true,refundInitiated:false})
    expect(await verifyNeutralRefundReceipt({id,actor,retrieve:async()=>{throw Error('offline')}},{db})).toMatchObject({retryable:true,refundInitiated:false})
    expect(await verifyNeutralRefundReceipt({id,actor,retrieve:async receiptId=>({id:receiptId,payment_intent,amount:6900,currency:'usd',status:'succeeded'})},{db})).toMatchObject({status:'REFUND_CONFIRMED',refundInitiated:false})
    expect((await client.query('SELECT status,provider_lookup_attempts FROM ot_neutral_refund_work')).rows).toEqual([{status:'REFUND_CONFIRMED',provider_lookup_attempts:2}])
    await client.query('ROLLBACK TO SAVEPOINT refund_case')
    const served=await readNeutralOperatorArtifact({orderId,actorKey:reviewerKey,artifactKind:'INTERNAL_PDF',expectedSha256:receipt.pdfSha256},{db})
    if(!served.ok)throw Error(served.blocker)
    expect(served.bytes.equals(report.pdf)).toBe(true)
    // Even after a valid audited read, only the assigned reviewer may approve.
    const review=async()=>(await client.query('SELECT status::text,reviewer_key,decided_at FROM ot_neutral_qa_review WHERE order_id=$1',[orderId])).rows
    const undecided=await review()
    expect(await approve('admin:other')).toMatchObject({ok:false})
    expect(await review()).toEqual(undecided)
    expect(await approve()).toMatchObject({ok:true,status:'APPROVED',customerArtifactPending:true})
    const promotionFlag='OT_NEUTRAL_CUSTOMER_ZIP_PROMOTION_ENABLED'
    const promotionState=async()=>(await client.query(`SELECT (SELECT count(*)::int FROM ot_fulfillment) AS fulfillments,
      (SELECT count(*)::int FROM ot_fulfillment_artifact) AS artifacts,q.fulfillment_id,q.customer_artifact_sha256,
      r.customer_zip_sha256,r.customer_zip_byte_size,r.customer_zip_locator,r.customer_zip_media_type,r.customer_zip_filename
      FROM ot_neutral_report_reservation r JOIN ot_neutral_qa_review q ON q.reservation_id=r.id WHERE r.order_id=$1`,[orderId])).rows
    const attempts=async()=>(await client.query('SELECT status,zip_sha256 FROM ot_neutral_customer_zip_attempt')).rows
    const unpromoted=[{fulfillments:0,artifacts:0,fulfillment_id:null,customer_artifact_sha256:null,customer_zip_sha256:null,
      customer_zip_byte_size:null,customer_zip_locator:null,customer_zip_media_type:null,customer_zip_filename:null}]
    expect(await promotionState()).toEqual(unpromoted)
    // Activation withdrawn after the object is durable but before promotion commits.
    await client.query('SAVEPOINT withdrawal_case')
    const writeThenWithdraw=jest.fn(async(input:Buffer)=>{
      const stored=await writeNeutralCustomerZip(input)
      process.env[promotionFlag]='false'
      return stored
    })
    expect(await promoteApprovedNeutralCustomerZip(orderId,{db,writeCustomerZip:writeThenWithdraw})).toEqual({ok:false,blocker:'FLAG_DISABLED'})
    expect(writeThenWithdraw).toHaveBeenCalledTimes(1)
    expect(await promotionState()).toEqual(unpromoted)
    expect(await attempts()).toEqual([{status:'WRITE_CONFIRMED',zip_sha256:sha}])
    expect((await readNeutralCustomerZip(locator)).equals(bytes)).toBe(true)
    // An explicitly re-enabled retry reuses the confirmed object without writing again.
    process.env[promotionFlag]='true'
    const retryWrite=jest.fn(writeNeutralCustomerZip)
    expect(await promoteApprovedNeutralCustomerZip(orderId,{db,writeCustomerZip:retryWrite})).toMatchObject({ok:true,created:true,sha256:sha})
    expect(retryWrite).not.toHaveBeenCalled()
    expect(await attempts()).toEqual([{status:'PROMOTED',zip_sha256:sha}])
    await client.query('ROLLBACK TO SAVEPOINT withdrawal_case')
    // SQL rollback does not undo object writes; remove the object so the normal branch writes it itself.
    expect(swapBlob(locator,null)?.equals(bytes)).toBe(true)
    // Activation withdrawn during the internal bundle read: no external write may start.
    await client.query('SAVEPOINT prewrite_case')
    const readThenWithdraw=async(...args:Parameters<typeof readNeutralBundle>)=>{
      const bundle=await readNeutralBundle(...args)
      process.env[promotionFlag]='false'
      return bundle
    }
    const blockedWrite=jest.fn(writeNeutralCustomerZip)
    expect(await promoteApprovedNeutralCustomerZip(orderId,{db,readBundle:readThenWithdraw,writeCustomerZip:blockedWrite})).toEqual({ok:false,blocker:'FLAG_DISABLED'})
    expect(blockedWrite).not.toHaveBeenCalled()
    expect(await promotionState()).toEqual(unpromoted)
    process.env[promotionFlag]='true'
    await client.query('ROLLBACK TO SAVEPOINT prewrite_case')
    expect(await promoteApprovedNeutralCustomerZip(orderId,{db})).toMatchObject({ok:true,created:true,sha256:sha})
    expect(await promoteApprovedNeutralCustomerZip(orderId,{db})).toMatchObject({ok:true,created:false,sha256:sha})
    const artifact=(await client.query('SELECT fulfillment_id,property_binding_fingerprint FROM ot_fulfillment_artifact')).rows[0]
    const store=createPrismaPacketDownloadStore(db,{neutralRestricted:true})
    const issue=async()=>{
      const capabilityValue=randomBytes(32).toString('base64url')
      const result=await store.issue({fulfillmentId:artifact.fulfillment_id,capabilityHash:hashPacketDownloadCapability(capabilityValue)!,ttlSeconds:600,maxUses:1})
      return {result,capabilityValue}
    }
    expect(artifact.property_binding_fingerprint).toBe(fingerprint)
    await client.query(`CREATE OR REPLACE TEMP VIEW ot_neutral_delivery_order AS SELECT o.*, '101 Different Road'::text AS "propertyAddress", true AS "paymentAuthoritative" FROM ot_order o`)
    expect((await issue()).result.ok).toBe(false)
    await client.query(`CREATE OR REPLACE TEMP VIEW ot_neutral_delivery_order AS SELECT o.*, '100 Example Street'::text AS "propertyAddress",
      EXISTS(SELECT 1 FROM ot_neutral_runtime_payment_binding b WHERE b.order_id=o.id AND b.session_id=o."stripeSessionId"
        AND NOT EXISTS(SELECT 1 FROM ot_neutral_runtime_settlement_reversal v WHERE v.payment_intent=b.payment_intent)) AS "paymentAuthoritative" FROM ot_order o`)
    const read=async(mode:'corrupt'|'interrupted'|'replaced'|'valid'|'reverse')=>{
      const issued=await issue()
      expect(issued.result).toMatchObject({ok:true,artifactSha256:sha,maxUses:1})
      const readBytes=jest.fn(async(input:{locator:string})=>{
        expect(input.locator).toBe(locator)
        if(mode==='reverse')await client.query(`INSERT INTO ot_neutral_runtime_settlement_reversal SELECT payment_intent FROM ot_neutral_runtime_payment_binding WHERE order_id=$1`,[orderId])
        if(mode==='interrupted')throw Error('interrupted storage read')
        return mode==='corrupt'?Buffer.alloc(bytes.length):readNeutralCustomerZip(input.locator)
      })
      const download=()=>readT2PacketForCapability({capabilityValue:issued.capabilityValue},{store,readBytes})
      const response=await download()
      if(mode==='valid') {
        if(!response.ok)throw new Error(response.blocker)
        expect(response.mediaType).toBe('application/zip')
        expect(response.bytes.equals(bytes)).toBe(true)
        expect(response.bytes.includes(report.pdf)).toBe(true)
        expect(response.bytes.includes(report.csv)).toBe(true)
      } else {
        expect(response.ok).toBe(false)
        expect(response).not.toHaveProperty('bytes')
        if(mode!=='reverse')expect(response).toMatchObject({blocker:'CAPABILITY_SPENT_REISSUE_REQUIRED'})
      }
      expect((await download()).ok).toBe(false)
      expect(readBytes).toHaveBeenCalledTimes(1)
    }
    await read('corrupt')
    await read('interrupted')
    // Replace the object actually held by the private SDK fake, then restore it for the valid read.
    const original=swapBlob(locator,Buffer.alloc(bytes.length,1))
    try {
      expect(original?.equals(bytes)).toBe(true)
      await expect(readNeutralCustomerZip(locator)).rejects.toThrow('NEUTRAL_ZIP_STORAGE_MISMATCH')
      await read('replaced')
    } finally {
      swapBlob(locator,original)
    }
    await read('valid')
    await read('reverse')
    expect((await issue()).result.ok).toBe(false)
  } finally {
    process.env=fixtureEnv
    await client.query('ROLLBACK')
  }
}
