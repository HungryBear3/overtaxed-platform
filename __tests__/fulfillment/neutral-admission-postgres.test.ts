/** @jest-environment node */
import { readCapture } from "@/lib/fulfillment-runtime/neutral-admission-store"
import { Client } from "pg"
import { execFileSync } from "node:child_process"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createNeutralTransactionExecutor } from "@/lib/fulfillment-runtime/neutral-db-executor"
import { observeNeutralStripeCheckout, reserveNeutralCheckoutOrder } from "@/lib/fulfillment-runtime/neutral-report-repository"
import { NEUTRAL_REPORT_COMMERCE_POLICY } from "@/lib/commerce/neutral-report-policy"

// Private socket only; no external database URL or hosted roles.
test("reservation and immutable evidence have one commit boundary",async()=>{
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
    await client.query(original.slice(0,original.indexOf('CREATE UNIQUE INDEX "ot_neutral_reservation_key"')))
    await client.query(`GRANT SELECT,INSERT,UPDATE ON ot_neutral_report_reservation TO ot_neutral_runtime;
      GRANT SELECT ON ot_neutral_runtime_order TO ot_neutral_runtime;`)
    const propertyPin="14000000000000", orderId="synthetic-order"
    await client.query(`INSERT INTO ot_order VALUES ($1,$2,'T2','CHECKOUT_PENDING','price_test','prod_test',NULL,0,6900,'usd',$3)`,[orderId,propertyPin,{policyVersion:NEUTRAL_REPORT_COMMERCE_POLICY.version}])
    const db=createNeutralTransactionExecutor(client)
    const at=new Date(Date.now()-5000).toISOString()
    const input={orderId,propertyPin,propertyAddress:"100 Example Street",officialRetrievedAt:at,officialOldestRetrievedAt:at,deadlineRetrievedAt:at,
      admissionSha256:"a".repeat(64),dataEvidenceSha256:"b".repeat(64),deadlineEvidenceSha256:"c".repeat(64),sourceContentSha256:"d".repeat(64),deadlineIdentitySha256:"e".repeat(64),
      capture:{version:1,pages:[{at,bytes:"W10="}],calendar:{at,bytes:"W10="}}}
    async function reserve(value:typeof input){
      await client.query("BEGIN; SET LOCAL ROLE ot_neutral_runtime")
      try {
        const result=await reserveNeutralCheckoutOrder(value,{db})
        await client.query("COMMIT")
        if(result.ok) expect(result.evidenceExpiresAt).toBe(Date.parse(value.officialOldestRetrievedAt)+86400000)
        return result.ok
      }catch(error){await client.query("ROLLBACK"); throw error}
    }
    expect(await reserve(input)).toBe(false)
    expect((await client.query("SELECT id FROM ot_neutral_report_reservation")).rowCount).toBe(0)
    await client.query(readFileSync("prisma/qualification/ot-admission-capture.sql","utf8"))
    expect(await reserve(input)).toBe(true)
    expect(await reserve({...input,propertyAddress:"101 Different Road"})).toBe(false)
    expect(await reserve({...input,admissionSha256:"f".repeat(64)})).toBe(true)
    expect(await reserve({...input,sourceContentSha256:"f".repeat(64)})).toBe(false)
    expect((await client.query("SELECT admission_sha256,payload FROM ot_admission_capture")).rows).toEqual([{admission_sha256:input.admissionSha256,payload:JSON.stringify(input.capture)}])
    await client.query("UPDATE ot_neutral_report_reservation SET status='ABANDONED'")
    const fresh=(await client.query('SELECT clock_timestamp() AS t')).rows[0].t.toISOString()
    const renewed={...input,officialRetrievedAt:fresh,officialOldestRetrievedAt:fresh,deadlineRetrievedAt:fresh,admissionSha256:'9'.repeat(64),capture:{...input.capture,calendar:{at:fresh,bytes:'W10='}}}
    expect(await reserve(renewed)).toBe(true)
    expect((await client.query('SELECT count(*)::int AS n FROM ot_admission_capture')).rows[0].n).toBe(2)
    Object.assign(input,renewed)
    const reservationId=(await client.query("SELECT id FROM ot_neutral_report_reservation")).rows[0].id
    await client.query(original.slice(original.indexOf('CREATE TABLE "ot_neutral_checkout_attempt"'),original.indexOf('CREATE INDEX "ot_neutral_checkout_attempt_status"')))
    await client.query(`INSERT INTO ot_neutral_checkout_attempt(id,reservation_id,order_id,checkout_key,idempotency_key,contract_sha256) VALUES ('attempt',$1,$2,'ck','idempotency',$3)`,[reservationId,orderId,input.admissionSha256])
    const observe=(id:string)=>observeNeutralStripeCheckout('attempt',{id,status:'open'},db)
    expect(await observe('cs_one')).toBe(true)
    const first=(await client.query('SELECT * FROM ot_neutral_checkout_attempt')).rows
    expect(await observe('cs_one')).toBe(true)
    expect(await observe('cs_other')).toBe(false)
    expect((await client.query('SELECT * FROM ot_neutral_checkout_attempt')).rows).toEqual(first)
    const authority={...input,reservationId}
    expect(await readCapture(db,authority)).toBeNull()
    // Synthetic lifecycle setup only, not proof of payment.
    await client.query("UPDATE ot_neutral_report_reservation SET paid_cohort_position=1,paid_admitted_at=now()")
    expect(await readCapture(db,authority)).toBeNull()
    await client.query(`UPDATE ot_order SET status='PAID',"stripeSessionId"='cs_fixture',"settledAmountCents"=6900,"settledCurrency"='usd',"amountPaid"=69;
      INSERT INTO ot_neutral_runtime_payment_binding VALUES ('synthetic-order','cs_fixture','pi_fixture')`)
    await client.query("SET ROLE ot_neutral_runtime")
    expect(await readCapture(db,authority)).toBe(JSON.stringify(input.capture))
    expect(await readCapture(db,{...authority,orderId:"foreign"})).toBeNull()
    expect(await readCapture(db,{...authority,dataEvidenceSha256:"0".repeat(64)})).toBeNull()
    expect(await readCapture(db,{...authority,propertyPin:"14000000000001"})).toBeNull()
    await client.query("RESET ROLE; INSERT INTO ot_neutral_runtime_settlement_reversal VALUES ('pi_fixture'); SET ROLE ot_neutral_runtime")
    expect(await readCapture(db,authority)).toBeNull()
    await expect(client.query("DELETE FROM ot_admission_capture")).rejects.toMatchObject({code:"42501"})
    await client.query("RESET ROLE; SET ROLE anon")
    await expect(client.query("SELECT * FROM ot_admission_capture")).rejects.toMatchObject({code:"42501"})
  }catch(error){
    if(!started) throw new Error(readFileSync(join(root,"pg.log"),"utf8"))
    throw error
  }finally{
    process.env=prior
    await client.end()
    if(started) execFileSync("pg_ctl",["-D",data,"-m","fast","-w","stop"],{stdio:"ignore"})
    rmSync(root,{recursive:true,force:true})
  }
},30000)
