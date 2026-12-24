/** @jest-environment node */

import { NextRequest } from "next/server"

type OrderRow = Record<string, any>

const state: {
  orders: Map<string, OrderRow>
  stripeSessions: Map<string, Record<string, any>>
} = {
  orders: new Map(),
  stripeSessions: new Map(),
}

let createCount = 0
let nowMs = Date.now()

function matchesWhere(row: OrderRow, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true
    if (key === "status") {
      if (typeof value === "string") return row.status === value
      if (value && typeof value === "object" && "in" in value) {
        return Array.isArray((value as { in?: unknown[] }).in) && (value as { in: unknown[] }).in.includes(row.status)
      }
      return false
    }
    if (key === "attempt") return row.attempt === value
    if (key === "updatedAt") {
      if (!(value instanceof Date) || !(row.updatedAt instanceof Date)) return false
      return row.updatedAt.getTime() === value.getTime()
    }
    if (key === "eligibilitySnapshot" && value && typeof value === "object" && "equals" in value) {
      return JSON.stringify(row.eligibilitySnapshot ?? null) === JSON.stringify((value as { equals: unknown }).equals)
    }
    const rowValue = row[key]
    // `{ not: null }` — the claim predicate binds `analysisAcknowledgedAt` this
    // way on T2, which the T3-era helper never saw and compared as a plain
    // object, so every claim lost its CAS.
    if (value && typeof value === "object" && "not" in value) {
      const excluded = (value as { not: unknown }).not
      return excluded === null ? rowValue != null : rowValue !== excluded
    }
    if (value === null) return rowValue == null
    if (rowValue instanceof Date && value instanceof Date) return rowValue.getTime() === value.getTime()
    return rowValue === value
  })
}

const mockIntent = jest.fn(async ():Promise<string|null> => "synthetic-attempt")
const mockReserve = jest.fn()
const mockOfficial = jest.fn(async () => ({ property: {
  pin: "09000000000000", class: "203", year: 2026, pin_num_cards: 1, nbhd: "12",
  char_bldg_sf: 1200, char_yrblt: 1950, char_type_resd: "1 Story", mailed_tot: 30000,
} }))
jest.mock("@/lib/commerce/neutral-checkout-runtime", () => ({
  loadNeutralCheckoutOfficialProperty: async () => ({...await mockOfficial(),capture:{
    binding:{dataEvidenceSha256:"1".repeat(64),deadlineEvidenceSha256:"2".repeat(64),admissionSha256:"3".repeat(64)},
    payload:{version:1,calendar:{at:"2026-11-06T18:00:00.000Z"},pages:[]},
  }}),
  neutralDeadlineEvidence: () => ({}), neutralAdmissionSha256: () => "a".repeat(64),
  reserveNeutralCheckout: async (input:unknown) => ({evidenceExpiresAt:nowMs+86400000,...await mockReserve(input)}), abandonNeutralCheckout: async () => false,
  intendNeutralCheckout: () => mockIntent(), observeNeutralCheckout: async () => true,
}))


jest.mock("stripe", () => {
  const create = jest.fn(async (_params: Record<string, unknown>, options?: { idempotencyKey?: string }) => {
    const id = `cs_contract_${++createCount}`
    const url = `https://checkout.stripe.test/${id}`
    state.stripeSessions.set(id, {
      id,
      url,
      status: "open",
      expires_at: _params.expires_at,
      idempotencyKey: options?.idempotencyKey ?? null,
    })
    return { id, url, status:"open", expires_at:_params.expires_at }
  })
  const retrievePrice = jest.fn(async (id: string) => ({
    id,
    active: true,
    type: "one_time",
    unit_amount: id === "price_t2" ? 6900 : 9700,
    currency: "usd",
    product: id === "price_t2" ? "prod_t2" : "prod_t3",
  }))
  const retrieveSession = jest.fn(async (id: string) => state.stripeSessions.get(id) ?? null)
  const Stripe = jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create, retrieve: retrieveSession } },
    prices: { retrieve: retrievePrice },
  }))
  return {
    __esModule: true,
    default: Stripe,
    __create: create,
    __retrievePrice: retrievePrice,
    __retrieveSession: retrieveSession,
  }
})

jest.mock("@/lib/marketing/preview-gate", () => ({
  hostFromRequest: jest.fn(() => "www.overtaxed-il.com"),
  isPreviewStubEnabled: jest.fn(() => false),
  marketingGateReason: jest.fn(() => "test"),
  previewNoopResponseBody: jest.fn(() => ({ mode: "preview_noop" })),
}))

jest.mock("@/lib/rate-limit", () => ({
  rateLimit: jest.fn(() => ({ allowed: true })),
  getClientIdentifier: jest.fn(() => "client-test"),
}))

jest.mock("@/lib/cook-county", () => ({
  searchPropertiesByAddress: jest.fn(async () => ({
    success: true,
    data: [{ pin: "09000000000000", property_address: "1 TEST ST", property_city: "ELK GROVE VILLAGE", township_name: "Elk Grove" }],
  })),
  getPropertyByPIN: jest.fn(async () => ({
    success: true,
    data: { pin: "09000000000000", address: "1 TEST ST", city: "ELK GROVE VILLAGE", zipCode: "60007", township: "Elk Grove" },
  })),
  normalizePIN: (value: string) => value.replace(/\D/g, ""),
}))

/**
 * The canonical snapshot the route evaluates.
 *
 * These two mocks replace a stub of `@/lib/appeals/township-deadlines` that
 * exported only `ASSESSOR_CALENDAR_URL` and the removed
 * `TOWNSHIP_DEADLINES_2026_SOURCE_UPDATED`. That module is now an adapter over
 * the canonical state and the route calls `projectTownshipDeadline` through it,
 * so the stub left the route calling `undefined`. Mocking the snapshot data
 * instead runs the real evaluator against a fixture.
 */
const mockSnapshot: {
  schemaVersion: number
  synthetic: boolean
  sources: Record<string, unknown>
  townships: Record<string, unknown>
} = { schemaVersion: 1, synthetic: true, sources: {}, townships: {} }

jest.mock("@/data/deadlines/cook-county.json", () => mockSnapshot)
jest.mock("@/lib/deadlines/commerce-deadline-authority", () => ({
  projectCommerceDeadline: jest.fn(async ({ township, at }: { township: unknown; at: Date }) => {
    const { evaluateOfficialDeadlineState, projectDeadline } = jest.requireActual("@/lib/deadlines/official-source-state")
    return projectDeadline(evaluateOfficialDeadlineState({ snapshot: mockSnapshot, township, stage: "assessor", evaluatedAt: at.toISOString() }), at.toISOString())
  }),
}))

/**
 * The signed eligibility policy.
 *
 * `SIGNED_ELIGIBILITY_POLICIES` is empty — OD-2 and OD-3 are unsigned — so paid
 * eligibility is closed in every configuration that ships. These reuse and
 * idempotency mechanics still have to hold the day a policy is signed, which is
 * the worst moment to discover they do not, so one is signed here for the
 * duration of the suite. `session-window-gates` proves the unsigned default
 * refuses on its own.
 */
const mockPolicy: { version: string | null } = { version: "test-policy-2026-08-19" }

jest.mock("@/lib/checkout/ot-contract", () => {
  const actual = jest.requireActual("@/lib/checkout/ot-contract")
  return {
    ...actual,
    signedPolicyVersion: () => mockPolicy.version,
    resolveEligibilityPolicy: () =>
      mockPolicy.version === null
        ? { signed: false, version: null, reason: "eligibility_policy_unsigned" }
        : {
            signed: true,
            version: mockPolicy.version,
            ownerDecisions: ["OD-2", "OD-3"],
            signedAt: "2026-08-19",
            evidenceThreshold: { minRelativeAssessmentGap: 0.15, minComparables: 3 },
          },
  }
})

jest.mock("@/lib/db", () => ({
  prisma: {
    oTOrder: {
      findUnique: jest.fn(async ({ where }: { where: { id?: string; contractKey?: string } }) => {
        if (where.id) {
          return Array.from(state.orders.values()).find((row) => row.id === where.id) ?? null
        }
        if (where.contractKey) {
          return state.orders.get(where.contractKey) ?? null
        }
        return null
      }),
      upsert: jest.fn(async ({ where, create }: { where: { contractKey: string }; create: OrderRow }) => {
        const existing = state.orders.get(where.contractKey)
        if (existing) return { ...existing }
        const row = {
          id: `ord_${state.orders.size + 1}`,
          attempt: 0,
          status: "CHECKOUT_PENDING",
          ...create,
          updatedAt: new Date(nowMs),
          createdAt: new Date(nowMs),
        }
        state.orders.set(where.contractKey, row)
        return { ...row }
      }),
      updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = Array.from(state.orders.values()).find((candidate) => matchesWhere(candidate, where))
        if (!row) return { count: 0 }
        const { attempt, ...rest } = data
        Object.assign(row, rest)
        if (attempt && typeof attempt === "object" && "increment" in attempt) {
          row.attempt = Number(row.attempt ?? 0) + Number((attempt as { increment: number }).increment)
        }
        row.updatedAt = new Date(nowMs)
        state.orders.set(String(row.contractKey), row)
        return { count: 1 }
      }),
    },
  },
}))

process.env.STRIPE_SECRET_KEY = "sk_test_contract"
process.env.STRIPE_PRICE_T2_DIY_PRO = "price_t2"
process.env.STRIPE_PRICE_T3_DFY = "price_t3"
process.env.OT_CHECKOUT_GATE_SECRET = "test-gate-secret-at-least-32-characters"

const stripeModule = jest.requireMock("stripe") as {
  __create: jest.Mock
}
const { POST } = require("@/app/api/checkout/session/route") as typeof import("@/app/api/checkout/session/route")

/**
 * These reuse/idempotency mechanics were written against T3 only because T3 was
 * the tier in front of them at the time. T3 / $97 DFY is now a held product and
 * refuses at 410 before any order row is touched, which would make every
 * assertion below vacuous. The mechanics themselves still have to hold for the
 * one tier that can reach a provider, so they are exercised against T2. The
 * hold on T3 is asserted separately at the bottom of this file.
 */
function request(checkoutKey: string, extra: Record<string, unknown> = {}) {
  return new NextRequest("https://www.overtaxed-il.com/api/checkout/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tier: "T2",
      email: "Buyer@example.com",
      name: " Buyer Name ",
      address: "1 Test St, Elk Grove Village IL 60007",
      checkoutKey,
      ...extra,
    }),
  })
}

/** A YYYY-MM-DD county calendar day, `days` from now. */
function countyDay(days: number, from: Date = new Date()): string {
  const at = new Date(from.getTime() + days * 24 * 60 * 60 * 1000)
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at)
}

/** Put a verified, currently-open Elk Grove window in the snapshot. */
function armWindow(closesInDays = 20) {
  const now = new Date()
  const url = "https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines"
  const source = {
    authority: "cook_county_assessor",
    sourceUrl: url,
    retrievedAt: new Date(now.getTime() - 5000).toISOString(),
    sourceUpdatedAt: null,
    contentSha256: "f".repeat(64),
    httpStatus: 200,
    finalUrl: url,
    parseStatus: "ok",
    parserVersion: "1.0.0",
  }
  mockSnapshot.synthetic = false
  mockSnapshot.sources = { assessor: source, bor: source }
  mockSnapshot.townships = {
    "elk-grove": {
      townshipName: "Elk Grove",
      stages: {
        assessor: {
          noticeDate: null,
          openDate: countyDay(-10, now),
          lastFileDate: countyDay(closesInDays, now),
        },
      },
    },
  }
}

/**
 * T2 requires the CC-10 acknowledgment on every checkout, and the token is
 * minted server-side against the snapshot that cleared the eligibility gate.
 * Each call here therefore takes the challenge first and presents it back —
 * the challenge writes no order and calls no provider.
 */
async function postT2(checkoutKey: string, extra: Record<string, unknown> = {}) {
  const challenge = await POST(request(checkoutKey, extra))
  const body = await challenge.json()
  if (body?.code !== "T2_ACKNOWLEDGMENT_REQUIRED") return challenge
  return POST(
    request(checkoutKey, {
      analysisAcknowledged: true,
      acknowledgmentToken: body.acknowledgmentToken,
      ...extra,
    }),
  )
}

beforeEach(() => {
  // Freeze Date inside the known calendar, without changing race scheduling.
  jest.useFakeTimers({ now: new Date("2026-11-06T18:00:00Z"), doNotFake: ["nextTick", "queueMicrotask", "hrtime", "performance", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] })
  jest.clearAllMocks()
  state.orders.clear()
  state.stripeSessions.clear()
  createCount = 0
  nowMs = Date.now()
  mockPolicy.version = "test-policy-2026-08-19"
  armWindow()
})

afterEach(() => jest.useRealTimers())

describe("POST /api/checkout/session server-authoritative OT contract reuse", () => {
  it("treats two browser nonces for the same normalized OT contract as one order and one payable session", async () => {
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    const second = await postT2("22222222-2222-4222-8222-222222222222")

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(await first.json()).toEqual(await second.json())
    expect(state.orders.size).toBe(1)
    expect(stripeModule.__create).toHaveBeenCalledTimes(1)
  })

  it("reuses the exact hosted URL for an already-bound open Stripe Checkout Session", async () => {
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    const url = (await first.json()).url

    const second = await postT2("33333333-3333-4333-8333-333333333333")
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ url })
    expect(stripeModule.__create).toHaveBeenCalledTimes(1)
  })

  it("reclaims a stale CHECKOUT_CREATING lease with the same attempt idempotency key instead of creating a new payable session", async () => {
    const key = "11111111-1111-4111-8111-111111111111"
    const first = await postT2(key)
    expect(first.status).toBe(200)

    const [contractKey, order] = Array.from(state.orders.entries())[0]
    order.status = "CHECKOUT_CREATING"
    order.stripeSessionId = null
    order.updatedAt = new Date(nowMs - 20 * 60 * 1000)
    state.orders.set(contractKey, order)

    const second = await postT2("44444444-4444-4444-8444-444444444444")
    expect(second.status).toBe(200)
    expect(stripeModule.__create).toHaveBeenCalledTimes(2)
    expect(stripeModule.__create.mock.calls[0][1]).toEqual(stripeModule.__create.mock.calls[1][1])
  })

  it("only increments the attempt after the prior bound session is confirmed expired", async () => {
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    expect(first.status).toBe(200)
    const [contractKey, order] = Array.from(state.orders.entries())[0]
    state.stripeSessions.set(String(order.stripeSessionId), {
      id: order.stripeSessionId,
      url: "https://checkout.stripe.test/expired",
      status: "expired",
      expires_at: Math.floor((nowMs - 60_000) / 1000),
    })

    const second = await postT2("55555555-5555-4555-8555-555555555555")
    expect(second.status).toBe(200)
    expect(state.orders.get(contractKey)?.attempt).toBe(1)
    expect(stripeModule.__create.mock.calls[1][1]).toEqual({ idempotencyKey: expect.stringMatching(/:1$/) })
  })

  it("allows only one provider creation when two workers race from the same pending row", async () => {
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    expect(first.status).toBe(200)
    stripeModule.__create.mockClear()

    const [contractKey, seedOrder] = Array.from(state.orders.entries())[0]
    seedOrder.status = "CHECKOUT_PENDING"
    seedOrder.stripeSessionId = null
    state.orders.set(contractKey, seedOrder)

    const db = jest.requireMock("@/lib/db") as {
      prisma: { oTOrder: { updateMany: jest.Mock } }
    }
    const realUpdateMany = db.prisma.oTOrder.updateMany.getMockImplementation() as (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }>
    let claimCalls = 0
    let releaseClaims!: () => void
    const claimBarrier = new Promise<void>((resolve) => { releaseClaims = resolve })
    db.prisma.oTOrder.updateMany.mockImplementation(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (args.data.status === "CHECKOUT_CREATING") {
        claimCalls += 1
        if (claimCalls <= 2) {
          if (claimCalls === 2) releaseClaims()
          await claimBarrier
        }
      }
      return realUpdateMany(args)
    })

    const [left, right] = await Promise.all([
      postT2("22222222-2222-4222-8222-222222222222"),
      postT2("33333333-3333-4333-8333-333333333333"),
    ])

    expect(stripeModule.__create).toHaveBeenCalledTimes(1)
    const payloads = await Promise.all([left.json(), right.json()])
    const urls = payloads.filter((body) => typeof body?.url === "string").map((body) => body.url)
    expect(new Set(urls).size).toBe(1)
    expect(urls.length).toBeGreaterThanOrEqual(1)
  })

  it("allows only one provider creation when two workers race to reclaim the same stale creating row", async () => {
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    expect(first.status).toBe(200)
    stripeModule.__create.mockClear()

    const [contractKey, order] = Array.from(state.orders.entries())[0]
    const staleUpdatedAt = new Date(nowMs - 20 * 60 * 1000)
    order.status = "CHECKOUT_CREATING"
    order.stripeSessionId = null
    order.updatedAt = staleUpdatedAt
    state.orders.set(contractKey, order)

    const db = jest.requireMock("@/lib/db") as {
      prisma: { oTOrder: { updateMany: jest.Mock } }
    }
    const realUpdateMany = db.prisma.oTOrder.updateMany.getMockImplementation() as (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }>
    let claimCalls = 0
    let releaseClaims!: () => void
    const claimBarrier = new Promise<void>((resolve) => { releaseClaims = resolve })
    db.prisma.oTOrder.updateMany.mockImplementation(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (args.data.status === "CHECKOUT_CREATING") {
        claimCalls += 1
        if (claimCalls <= 2) {
          if (claimCalls === 2) releaseClaims()
          await claimBarrier
        }
      }
      return realUpdateMany(args)
    })

    const [left, right] = await Promise.all([
      postT2("44444444-4444-4444-8444-444444444444"),
      postT2("55555555-5555-4555-8555-555555555555"),
    ])

    expect(stripeModule.__create).toHaveBeenCalledTimes(1)
    const payloads = await Promise.all([left.json(), right.json()])
    const urls = payloads.filter((body) => typeof body?.url === "string").map((body) => body.url)
    expect(new Set(urls).size).toBe(1)
    expect(urls.length).toBeGreaterThanOrEqual(1)
  })

  it("creates no order at all when the filing window is too close to sell into", async () => {
    // This case used to prove that the Stripe session-expiry clamp
    // (STRIPE_MIN_CHECKOUT_SECONDS, 30 minutes) refused without stranding a
    // pre-created order in CHECKOUT_CREATING.
    //
    // The approved three-business-day product cutoff now refuses the same
    // request earlier and for the better reason: a window closing today has no
    // business days left, so there is no packet to sell regardless of how long
    // a provider session could live. Because that cutoff runs before any order
    // row is written, the original invariant is not merely preserved but
    // strengthened — there is no order to strand.
    //
    // The provider clamp remains in the route as defence in depth. Behind a
    // three-business-day floor it is no longer reachable on this path, since a
    // close date that far out always leaves far more than thirty minutes.
    jest.useFakeTimers().setSystemTime(new Date("2026-07-23T23:45:30.000Z"))
    nowMs = Date.now()
    armWindow(0)

    // Called directly rather than through `postT2`: the refusal lands before
    // the acknowledgment gate, and that helper consumes the body it inspects.
    const res = await POST(request("66666666-6666-4666-8666-666666666666"))

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      code: "CHECKOUT_WINDOW_CLOSING_TOO_SOON",
      minimumBusinessDays: 3,
    })
    expect(stripeModule.__create).not.toHaveBeenCalled()
    expect(state.orders.size).toBe(0)
  })

  it("does not create or reuse any order row for the held T3 tier", async () => {
    const res = await POST(new NextRequest("https://www.overtaxed-il.com/api/checkout/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tier: "T3",
        email: "Buyer@example.com",
        name: " Buyer Name ",
        address: "1 Test St, Elk Grove Village IL 60007",
        checkoutKey: "77777777-7777-4777-8777-777777777777",
      }),
    }))

    expect(res.status).toBe(410)
    expect(await res.json()).toMatchObject({ code: "PRODUCT_HELD", product: "T3_DFY" })
    // The reuse machinery is upstream of the provider but downstream of the
    // hold: a held tier must not even acquire a contract key, or a later
    // release would find half-formed rows waiting to be reused.
    expect(state.orders.size).toBe(0)
    expect(stripeModule.__create).not.toHaveBeenCalled()
  })

  it("will not sell a dated report if production is inactive", async () => {
    const prior=process.env
    process.env={...prior, OT_NEUTRAL_REPORT_CHECKOUT_ENABLED:"true", OT_RECORDS_YEAR_ROUND:"true", OT_NEUTRAL_REPORT_PRODUCTION_ENABLED:"true", OT_NEUTRAL_REPORT_ACTIVE:"0"}
    try {
      const result=await POST(request("11111111-1111-4111-8111-111111111111",{recordsOnly:true}))
      expect((await result.json()).code).toBe("RECORDS_UNAVAILABLE")
      expect(mockOfficial).not.toHaveBeenCalled()
      expect(state.orders.size).toBe(0)
    } finally { process.env=prior }
  })

  it.each(["source", "intent"])("dated checkout: %s refusal is not a filing-window or provider failure",async failure=>{
    const prior=process.env
    process.env={...prior,OT_NEUTRAL_REPORT_CHECKOUT_ENABLED:"true",OT_RECORDS_YEAR_ROUND:"true",OT_NEUTRAL_REPORT_ACTIVE:"1",OT_NEUTRAL_REPORT_PRODUCTION_ENABLED:"true"}
    mockReserve.mockResolvedValue({ok:true}); armWindow(-1)
    try {
      if(failure==="source") mockOfficial.mockResolvedValueOnce({property:{} as never})
      else mockIntent.mockResolvedValueOnce(null)
      const id="11111111-1111-4111-8111-111111111111"
      const response=failure==="source"?await POST(request(id,{recordsOnly:true})):await postT2(id,{recordsOnly:true})
      expect(await response.json()).toMatchObject({code:failure==="source"?"RECORDS_UNAVAILABLE":"CHECKOUT_INTENT_UNAVAILABLE"})
      expect(stripeModule.__create).not.toHaveBeenCalled()
      if(failure==="intent")expect((await postT2(id,{recordsOnly:true})).status).toBe(200)
    } finally {process.env=prior;mockReserve.mockReset()}
  })

  it.each(["20:00", "21:40"])("reserves generation time before UTC records year ends at %s", async clock => {
    const prior=process.env
    process.env={...prior,OT_NEUTRAL_REPORT_CHECKOUT_ENABLED:"true",OT_RECORDS_YEAR_ROUND:"true",OT_NEUTRAL_REPORT_ACTIVE:"1",OT_NEUTRAL_REPORT_PRODUCTION_ENABLED:"true"}
    nowMs=Date.parse(`2026-12-31T${clock}:00Z`)
    jest.setSystemTime(nowMs)
    armWindow(-1)
    mockReserve.mockResolvedValue({ok:true})
    try {
      const res=await postT2("11111111-1111-4111-8111-111111111111",{recordsOnly:true})
      if(clock==="21:40") {
        expect(res.status).toBe(409)
        expect(stripeModule.__create).not.toHaveBeenCalled()
      } else {
        expect(res.status).toBe(200)
        expect(stripeModule.__create.mock.calls[0][0].expires_at).toBe(Date.parse("2026-12-31T21:59:59Z")/1000)
      }
    } finally {process.env=prior;mockReserve.mockReset()}
  })

  it("withholds a new records URL when provider expiry differs from the bound expiry",async()=>{
    const prior=process.env
    process.env={...prior,OT_NEUTRAL_REPORT_CHECKOUT_ENABLED:"true",OT_RECORDS_YEAR_ROUND:"true",OT_NEUTRAL_REPORT_ACTIVE:"1",OT_NEUTRAL_REPORT_PRODUCTION_ENABLED:"true"}
    armWindow(-1)
    mockReserve.mockResolvedValue({ok:true})
    stripeModule.__create.mockResolvedValueOnce({id:"cs_test_drift",url:"https://checkout.example.invalid",status:"open",expires_at:Math.floor(nowMs/1000)+90000})
    try {
      const result=await postT2("11111111-1111-4111-8111-111111111111",{recordsOnly:true})
      expect(stripeModule.__create).toHaveBeenCalledTimes(1)
      expect(result.status).toBe(409)
      expect(await result.json()).not.toHaveProperty("url")
    } finally {process.env=prior;mockReserve.mockReset()}
  })

  it.each(["expired", "long", "missing", "valid"])("checks records session authority on reuse: %s",async scenario=>{
    const prior=process.env
    process.env={...prior,OT_NEUTRAL_REPORT_CHECKOUT_ENABLED:"true",OT_RECORDS_YEAR_ROUND:"true",OT_NEUTRAL_REPORT_ACTIVE:"1",OT_NEUTRAL_REPORT_PRODUCTION_ENABLED:"true"}
    armWindow(-1)
    mockReserve.mockResolvedValue({ok:true})
    const buy=()=>postT2("11111111-1111-4111-8111-111111111111",{recordsOnly:true})
    try {
      expect((await buy()).status).toBe(200)
      const session=Array.from(state.stripeSessions.values())[0]
      const expiry=stripeModule.__create.mock.calls[0][0].expires_at
      session.expires_at=scenario==="expired" ? Math.floor(nowMs/1000) : scenario==="long" ? expiry+1 : scenario==="missing" ? undefined : expiry
      const replay=await buy()
      expect(replay.status).toBe(scenario==="valid"?200:409)
      if(scenario!=="valid")expect(await replay.json()).not.toHaveProperty("url")
      expect(stripeModule.__create).toHaveBeenCalledTimes(1)
    } finally {process.env=prior;mockReserve.mockReset()}
  })

  it.each([60,170])("bounds dated session against winning capture with %i minutes remaining",async minutes=>{
    const prior=process.env
    process.env={...prior,OT_NEUTRAL_REPORT_CHECKOUT_ENABLED:"true",OT_RECORDS_YEAR_ROUND:"true",OT_NEUTRAL_REPORT_ACTIVE:"1",OT_NEUTRAL_REPORT_PRODUCTION_ENABLED:"true"}
    armWindow(-1)
    mockReserve.mockResolvedValueOnce({ok:true,evidenceExpiresAt:nowMs+minutes*60000})
    try {
      const res=await postT2("11111111-1111-4111-8111-111111111111",{recordsOnly:true})
      if(minutes===60){ expect(res.status).toBe(409);expect(stripeModule.__create).not.toHaveBeenCalled() }
      else {expect(res.status).toBe(200);expect(stripeModule.__create.mock.calls[0][0].expires_at).toBe(Math.floor(nowMs/1000)+3000)}
    } finally {process.env=prior;mockReserve.mockReset()}
  })

  it.each([-1, 1, 20])("dated records only: verified window closes in %i days", async days => {
    const prior = process.env
    process.env = { ...prior, OT_NEUTRAL_REPORT_CHECKOUT_ENABLED: "true", OT_RECORDS_YEAR_ROUND: "true", OT_NEUTRAL_REPORT_PRODUCTION_ENABLED: "true", OT_NEUTRAL_REPORT_ACTIVE: "1" }
    mockPolicy.version = null
    mockReserve.mockResolvedValue({ ok: true })
    armWindow(days)
    const id = "11111111-1111-4111-8111-111111111111"
    try {
      const challenge = await POST(request(id, {recordsOnly: true}))
      const body = await challenge.json()
      expect(body).toMatchObject({code:"T2_ACKNOWLEDGMENT_REQUIRED", recordsYear:2026, window:{status:days < 0 ? "closed" : "open"}})
      expect(state.orders.size).toBe(0)
      expect(stripeModule.__create).not.toHaveBeenCalled()
      const result = await postT2(id,{recordsOnly:true})
      expect(result.status).toBe(200)
      expect(mockReserve).toHaveBeenCalledTimes(1)
      expect(stripeModule.__create).toHaveBeenCalledTimes(1)
      expect(mockReserve).toHaveBeenCalledWith(expect.objectContaining({
        capture:expect.objectContaining({version:1}),admissionSha256:"3".repeat(64),deadlineEvidenceSha256:"2".repeat(64),
      }))
      expect(Array.from(state.orders.values())[0].windowStatus).toBe(days < 0 ? "closed" : "open")
    } finally { process.env = prior; mockReserve.mockReset() }
  })

  it.each(["open", "unsupported", "closed"])("keeps the selected records product independent of legacy authority: %s", async scenario => {
    const prior = process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED
    process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED = "true"
    mockReserve.mockResolvedValue({ ok: true })
    if (scenario === "closed") armWindow(-1)
    if (scenario === "unsupported") mockOfficial.mockResolvedValueOnce({ property: {
      pin: "09000000000000", class: "299", year: 2026, pin_num_cards: 1, nbhd: "12",
      char_bldg_sf: 1200, char_yrblt: 1950, char_type_resd: "1 Story", mailed_tot: 30000,
    } })
    try {
      const result = await postT2("11111111-1111-4111-8111-111111111111")
      if (scenario === "open") {
        expect(result.status).toBe(200)
        expect(mockReserve).toHaveBeenCalledTimes(1)
        expect(Array.from(state.orders.values())[0].eligibilitySnapshot).toMatchObject({policyVersion:"ot-neutral-records-report/2026-09-15"})
        expect(stripeModule.__create).toHaveBeenCalledTimes(1)
      } else {
        expect(result.status).toBe(409)
        if (scenario === "closed") expect(mockOfficial).not.toHaveBeenCalled()
        expect(mockReserve).not.toHaveBeenCalled()
        expect(state.orders.size).toBe(0)
        expect(stripeModule.__create).not.toHaveBeenCalled()
      }
    } finally {
      mockReserve.mockReset()
      if (prior === undefined) delete process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED
      else process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED = prior
    }
  })

  it.each(["refusal", "throw"])("neutral reservation %s before claim leaves a retryable pending order", async failure => {
    const prior = process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED
    process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED = "true"
    mockPolicy.version = null
    if (failure === "throw") mockReserve.mockRejectedValueOnce(new Error("reservation unavailable"))
    else mockReserve.mockResolvedValueOnce({ok: false})
    mockReserve.mockResolvedValueOnce({ok: true})
    try {
      const first = await postT2("11111111-1111-4111-8111-111111111111")
      expect(first.status).toBe(503)
      expect(stripeModule.__create).not.toHaveBeenCalled()
      expect(Array.from(state.orders.values())[0].status).toBe("CHECKOUT_PENDING")
      const next = await postT2("22222222-2222-4222-8222-222222222222")
      expect(next.status).toBe(200)
      expect(mockReserve).toHaveBeenCalledTimes(2)
      expect(state.orders.size).toBe(1)
      expect(stripeModule.__create).toHaveBeenCalledTimes(1)
    } finally {
      mockReserve.mockReset()
      if (prior === undefined) delete process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED
      else process.env.OT_NEUTRAL_REPORT_CHECKOUT_ENABLED = prior
    }
  })

  it("recovers a lost provider response under a different nonce without a second payable session", async () => {
    type CreateFn = (params: Record<string, unknown>, options?: { idempotencyKey?: string }) => Promise<{ id: string; url: string }>
    const realCreate = stripeModule.__create.getMockImplementation() as CreateFn
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined)
    const committedParams = new Map<string, string>()
    let responseLost = false

    // Provider-side idempotency: a known key replays its session, and the same
    // key with different parameters is refused. The first response is lost
    // only AFTER the provider has committed the session.
    stripeModule.__create.mockImplementation((async (params, options) => {
      const key = options?.idempotencyKey
      if (!key) throw new Error("checkout creation must carry an idempotency key")
      const serialized = JSON.stringify(params)
      const existing = Array.from(state.stripeSessions.values()).find((session) => session.idempotencyKey === key)
      if (existing) {
        if (committedParams.get(key) !== serialized) throw new Error("idempotency_error: parameters differ")
        return { id: String(existing.id), url: String(existing.url) }
      }
      const created = await realCreate(params, options)
      committedParams.set(key, serialized)
      if (!responseLost) {
        responseLost = true
        throw new Error("simulated connection reset after provider commit")
      }
      return created
    }) as CreateFn)

    try {
      const first = await postT2("11111111-1111-4111-8111-111111111111")
      expect(first.status).toBe(502)
      expect(await first.json()).toMatchObject({ code: "CHECKOUT_PROVIDER_ERROR" })
      expect(stripeModule.__create).toHaveBeenCalledTimes(1)
      expect(state.stripeSessions.size).toBe(1)
      expect(state.orders.size).toBe(1)

      const [contractKey, failedOrder] = Array.from(state.orders.entries())[0]
      const orderId = failedOrder.id
      expect(failedOrder.status).toBe("CHECKOUT_FAILED")
      expect(failedOrder.stripeSessionId ?? null).toBeNull()
      const committed = Array.from(state.stripeSessions.values())[0]

      nowMs += 5000
      jest.setSystemTime(nowMs)
      const second = await postT2("88888888-8888-4888-8888-888888888888")
      expect(second.status).toBe(200)
      expect(await second.json()).toEqual({ url: committed.url })

      expect(stripeModule.__create).toHaveBeenCalledTimes(2)
      expect(stripeModule.__create.mock.calls[1]).toEqual(stripeModule.__create.mock.calls[0])
      expect(stripeModule.__create.mock.calls[0][1]).toEqual({ idempotencyKey: `ot:${contractKey}:0` })
      expect(createCount).toBe(1)
      expect(Array.from(state.stripeSessions.values()).filter((session) => session.status === "open")).toHaveLength(1)
      expect(state.orders.size).toBe(1)
      expect(state.orders.get(contractKey)).toMatchObject({
        id: orderId,
        checkoutKey: "11111111-1111-4111-8111-111111111111",
        attempt: 0,
        status: "CHECKOUT_CREATED",
        stripeSessionId: committed.id,
      })
    } finally {
      stripeModule.__create.mockImplementation(realCreate)
      errorSpy.mockRestore()
    }
  })

  it.each(["CHECKOUT_FAILED", "CHECKOUT_CREATING"])("binds the expiry before the provider call and replays it from %s", async (retryStatus) => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined)
    let rowAtCreate: OrderRow | null = null
    stripeModule.__create.mockImplementationOnce(async () => {
      rowAtCreate = { ...Array.from(state.orders.values())[0] }
      throw new Error("simulated lost response")
    })

    try {
      const first = await postT2("11111111-1111-4111-8111-111111111111")
      expect(first.status).toBe(502)
      const firstParams = stripeModule.__create.mock.calls[0][0] as { expires_at: number }
      const boundExpiry = new Date(firstParams.expires_at * 1000)
      expect(rowAtCreate).toMatchObject({ status: "CHECKOUT_CREATING", checkoutSessionExpiresAt: boundExpiry })

      const order = Array.from(state.orders.values())[0]
      nowMs += 5 * 60 * 1000
      jest.setSystemTime(nowMs)
      order.status = retryStatus
      order.updatedAt = new Date(nowMs - 20 * 60 * 1000)

      const second = await postT2("22222222-2222-4222-8222-222222222222")
      expect(second.status).toBe(200)
      expect(stripeModule.__create).toHaveBeenCalledTimes(2)
      expect(stripeModule.__create.mock.calls[1]).toEqual(stripeModule.__create.mock.calls[0])
      expect(order).toMatchObject({ status: "CHECKOUT_CREATED", attempt: 0, checkoutSessionExpiresAt: boundExpiry })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it.each([
    { label: "failed attempt whose bound expiry has passed", status: "CHECKOUT_FAILED", expired: true },
    { label: "stale creating attempt whose bound expiry has passed", status: "CHECKOUT_CREATING", expired: true },
    { label: "legacy failed attempt with no recorded expiry", status: "CHECKOUT_FAILED", expired: false },
    { label: "legacy stale creating attempt with no recorded expiry", status: "CHECKOUT_CREATING", expired: false },
  ])("refuses a $label without claiming it or calling the provider", async ({ status, expired }) => {
    const { prisma: db } = jest.requireMock("@/lib/db") as { prisma: { oTOrder: { updateMany: jest.Mock } } }
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    expect(first.status).toBe(200)

    const [contractKey, order] = Array.from(state.orders.entries())[0]
    order.status = status
    order.stripeSessionId = null
    order.checkoutSessionExpiresAt = expired ? new Date(nowMs - 1000) : null
    order.updatedAt = new Date(nowMs - 20 * 60 * 1000)
    const before = { ...order }
    stripeModule.__create.mockClear()
    db.oTOrder.updateMany.mockClear()

    const retry = await postT2("22222222-2222-4222-8222-222222222222")
    expect(retry.status).toBe(409)
    const body = await retry.json()
    expect(body).toMatchObject({ code: "CHECKOUT_STATE_UNRESOLVED" })
    expect(body).not.toHaveProperty("url")
    expect(stripeModule.__create).not.toHaveBeenCalled()
    expect(db.oTOrder.updateMany).not.toHaveBeenCalled()
    expect(state.orders.get(contractKey)).toEqual(before)
    expect(state.orders.size).toBe(1)
  })

  it("binds a new expiry only for the new attempt after a confirmed expired session", async () => {
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    expect(first.status).toBe(200)
    const order = Array.from(state.orders.values())[0]
    state.stripeSessions.get(String(order.stripeSessionId))!.status = "expired"
    nowMs += 60_000
    jest.setSystemTime(nowMs)

    const second = await postT2("22222222-2222-4222-8222-222222222222")
    expect(second.status).toBe(200)
    const [firstCall, secondCall] = stripeModule.__create.mock.calls as Array<[{ expires_at: number }, { idempotencyKey: string }]>
    expect(secondCall[0].expires_at).toBe(firstCall[0].expires_at + 60)
    expect(secondCall[1].idempotencyKey).toMatch(/:1$/)
    expect(order.attempt).toBe(1)
    expect(order.checkoutSessionExpiresAt).toEqual(new Date(secondCall[0].expires_at * 1000))
  })

  it("keeps the same key and expiry, and never a second session, when a retry carries different GA identifiers", async () => {
    type CreateFn = (params: Record<string, unknown>, options?: { idempotencyKey?: string }) => Promise<{ id: string; url: string }>
    const realCreate = stripeModule.__create.getMockImplementation() as CreateFn
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined)
    let committed: { key?: string; params: string; result: { id: string; url: string } } | null = null
    stripeModule.__create.mockImplementation((async (params, options) => {
      if (committed && committed.key === options?.idempotencyKey) {
        if (committed.params !== JSON.stringify(params)) throw new Error("idempotency_error: parameters differ")
        return committed.result
      }
      const result = await realCreate(params, options)
      committed = { key: options?.idempotencyKey, params: JSON.stringify(params), result }
      throw new Error("simulated lost response")
    }) as CreateFn)

    try {
      const first = await postT2("11111111-1111-4111-8111-111111111111", { gaClientId: "1234567890.1234567890" })
      expect(first.status).toBe(502)
      await postT2("22222222-2222-4222-8222-222222222222", { gaClientId: "9876543210.1234567890" })

      const [firstCall, secondCall] = stripeModule.__create.mock.calls
      expect(stripeModule.__create).toHaveBeenCalledTimes(2)
      expect(secondCall[1]).toEqual(firstCall[1])
      expect(secondCall[0].expires_at).toBe(firstCall[0].expires_at)
      expect(createCount).toBe(1)
      expect(state.stripeSessions.size).toBe(1)
      expect(Array.from(state.orders.values())[0].attempt).toBe(0)
    } finally {
      stripeModule.__create.mockImplementation(realCreate)
      errorSpy.mockRestore()
    }
  })

  it.each(["error", "success"])("does not finalize after a same-attempt takeover (%s)", async outcome => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined)
    stripeModule.__create.mockImplementationOnce(async () => {
      const order = Array.from(state.orders.values())[0]
      order.updatedAt = new Date(nowMs + 1200000)
      if (outcome === "error") throw new Error("lost lease")
      return { id: "cs_synthetic_old", url: "https://example.invalid/old" }
    })
    try {
      const result = await postT2("11111111-1111-4111-8111-111111111111")
      expect(result.status).toBe(500)
      expect(await result.json()).toMatchObject({ code: "CHECKOUT_STATE_UNRESOLVED" })
      expect(Array.from(state.orders.values())[0].status).toBe("CHECKOUT_CREATING")
    } finally { spy.mockRestore() }
  })

  it("does not let a stale owner's late failure overwrite a newer attempt", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined)
    stripeModule.__create.mockImplementationOnce(async () => {
      Array.from(state.orders.values())[0].attempt = 1
      throw new Error("simulated late failure")
    })

    try {
      const stale = await postT2("11111111-1111-4111-8111-111111111111")
      expect(stale.status).toBe(500)
      expect(await stale.json()).toMatchObject({ code: "CHECKOUT_STATE_UNRESOLVED" })
      expect(Array.from(state.orders.values())[0]).toMatchObject({ status: "CHECKOUT_CREATING", attempt: 1 })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it.each<{ label: string; lookup: () => Promise<unknown>; status: number; code: string }>([
    { label: "returns no session", lookup: async () => null, status: 409, code: "CHECKOUT_ALREADY_STARTED" },
    {
      label: "returns an unrecognized status",
      lookup: async () => ({ status: "unknown", url: "https://checkout.stripe.test/unknown" }),
      status: 409,
      code: "CHECKOUT_ALREADY_STARTED",
    },
    {
      label: "loses its transport",
      lookup: async () => { throw new Error("simulated provider lookup failure") },
      status: 502,
      code: "CHECKOUT_PROVIDER_ERROR",
    },
  ])("holds the bound session when the provider lookup $label", async ({ lookup, status, code }) => {
    const { __retrieveSession: retrieveSession } = jest.requireMock("stripe") as { __retrieveSession: jest.Mock }
    const { prisma: db } = jest.requireMock("@/lib/db") as { prisma: { oTOrder: { updateMany: jest.Mock } } }
    const realRetrieve = retrieveSession.getMockImplementation() as (id: string) => Promise<unknown>
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined)

    try {
      const first = await postT2("11111111-1111-4111-8111-111111111111")
      expect(first.status).toBe(200)
      const { url } = await first.json()
      const [contractKey, order] = Array.from(state.orders.entries())[0]
      const before = { ...order }
      retrieveSession.mockClear()
      db.oTOrder.updateMany.mockClear()
      retrieveSession.mockImplementation(lookup)

      const held = await postT2("99999999-9999-4999-8999-999999999999")
      expect(held.status).toBe(status)
      const body = await held.json()
      expect(body).toMatchObject({ code })
      expect(body).not.toHaveProperty("url")
      expect(retrieveSession).toHaveBeenCalledTimes(1)
      expect(retrieveSession).toHaveBeenCalledWith(before.stripeSessionId)
      expect(db.oTOrder.updateMany).not.toHaveBeenCalled()
      expect(state.orders.get(contractKey)).toEqual(before)
      expect(stripeModule.__create).toHaveBeenCalledTimes(1)

      // Once the provider answers again, the original session is reused.
      retrieveSession.mockImplementation(realRetrieve)
      const recovered = await postT2("99999999-9999-4999-8999-999999999999")
      expect(recovered.status).toBe(200)
      expect(await recovered.json()).toEqual({ url })
      expect(retrieveSession).toHaveBeenCalledTimes(2)
      expect(stripeModule.__create).toHaveBeenCalledTimes(1)
      expect(state.stripeSessions.size).toBe(1)
      expect(state.orders.size).toBe(1)
    } finally {
      retrieveSession.mockImplementation(realRetrieve)
      errorSpy.mockRestore()
    }
  })

  it.each(["PAID", "PAID_RECOVERY_REQUIRED"])("refuses a %s order replay under the same or a different nonce without contacting checkout sessions", async (paidStatus) => {
    const { __retrieveSession: retrieveSession } = jest.requireMock("stripe") as { __retrieveSession: jest.Mock }
    const { prisma: db } = jest.requireMock("@/lib/db") as { prisma: { oTOrder: { updateMany: jest.Mock } } }
    const originalNonce = "11111111-1111-4111-8111-111111111111"
    const first = await postT2(originalNonce)
    expect(first.status).toBe(200)

    const [contractKey, order] = Array.from(state.orders.entries())[0]
    order.status = paidStatus
    const session = state.stripeSessions.get(String(order.stripeSessionId))
    expect(session).toBeDefined()
    session!.status = "complete"
    const before = { ...order }
    retrieveSession.mockClear()
    db.oTOrder.updateMany.mockClear()

    for (const nonce of [originalNonce, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]) {
      const replay = await postT2(nonce)
      expect(replay.status).toBe(409)
      const body = await replay.json()
      expect(body).toMatchObject({ code: "ORDER_ALREADY_PAID" })
      expect(body).not.toHaveProperty("url")
    }

    expect(stripeModule.__create).toHaveBeenCalledTimes(1)
    expect(retrieveSession).not.toHaveBeenCalled()
    expect(db.oTOrder.updateMany).not.toHaveBeenCalled()
    expect(state.orders.size).toBe(1)
    expect(state.orders.get(contractKey)).toEqual(before)
    expect(state.stripeSessions.size).toBe(1)
    expect(Array.from(state.stripeSessions.values()).filter((candidate) => candidate.status === "open")).toHaveLength(0)
  })

  it("does not reopen checkout when the provider session is complete but the order is not yet marked paid", async () => {
    const { __retrieveSession: retrieveSession } = jest.requireMock("stripe") as { __retrieveSession: jest.Mock }
    const first = await postT2("11111111-1111-4111-8111-111111111111")
    expect(first.status).toBe(200)

    const [contractKey, order] = Array.from(state.orders.entries())[0]
    const session = state.stripeSessions.get(String(order.stripeSessionId))
    expect(session).toBeDefined()
    session!.status = "complete"
    const before = { ...order }
    retrieveSession.mockClear()

    const replay = await postT2("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
    expect(replay.status).toBe(409)
    const body = await replay.json()
    expect(body).toMatchObject({ code: "CHECKOUT_ALREADY_STARTED" })
    expect(body).not.toHaveProperty("url")
    expect(retrieveSession).toHaveBeenCalledTimes(1)
    expect(stripeModule.__create).toHaveBeenCalledTimes(1)
    expect(state.orders.size).toBe(1)
    expect(state.orders.get(contractKey)).toEqual(before)
    expect(state.stripeSessions.size).toBe(1)
  })
})
