/** @jest-environment node */
import { TOWNSHIPS } from "@/lib/townships";
import { INFORMATIONAL_SOURCE_URL as SOURCE } from "@/lib/deadlines/informational-snapshot";
import { createInformationalSnapshotStore, informationalSnapshotStore, INFORMATIONAL_SNAPSHOT_KEY, INFORMATIONAL_SNAPSHOT_KEY_2027, type InformationalSnapshotClient } from "@/lib/deadlines/informational-snapshot-store";
jest.mock("server-only", () => ({}));
let mockDatabaseLoads = 0;
jest.mock("@/lib/db", () => { mockDatabaseLoads++; throw new Error("synthetic unavailable database configuration"); });
const original = process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED;
afterEach(() => { if (original === undefined) delete process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED; else process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = original; });
function setup() {
  const query = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn();
  const client = { $queryRaw: query, $transaction: transaction } as unknown as InformationalSnapshotClient;
  return { query, transaction, store: createInformationalSnapshotStore(client) };
}
test("default adapter avoids database initialization while off and suppresses import failure", async () => {
  delete process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED;
  expect(await informationalSnapshotStore()).toBeNull();
  expect(mockDatabaseLoads).toBe(0);
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  expect(await informationalSnapshotStore()).toBeNull();
  expect(mockDatabaseLoads).toBe(1);
});
test.each([undefined, "", "false", "1", "TRUE"])("disabled configuration %s performs no database access", async flag => {
  if (flag === undefined) delete process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED; else process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = flag;
  const { store, query, transaction } = setup();
  expect(await store.read(new Date())).toBeNull();
  expect(await store.publish("{}" )).toBe("REFUSED");
  expect(query).not.toHaveBeenCalled(); expect(transaction).not.toHaveBeenCalled();
});
test("read is bounded and uses only the dedicated namespace; missing/malformed rows refuse", async () => {
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  const { store, query } = setup();
  expect(await store.read(new Date("2026-09-12T08:22:00.000Z"))).toBeNull();
  expect(query.mock.calls[0][0].values).toEqual([100001, INFORMATIONAL_SNAPSHOT_KEY]);
  query.mockResolvedValue([{ value: "not-json" }]);
  expect(await store.read(new Date())).toBeNull();
});
test("raw database errors are suppressed and not mistaken for publication", async () => {
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  const { store, query, transaction } = setup();
  query.mockRejectedValue(new Error("sensitive provider text"));
  transaction.mockRejectedValue(new Error("sensitive provider text"));
  expect(await store.read(new Date())).toBeNull();
  expect(await store.publish("{}")).toBe("REFUSED");
});
test("late read disable and oversized publication fail closed", async () => {
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  const { store, query, transaction } = setup();
  query.mockImplementation(async () => { delete process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED; return []; });
  expect(await store.read(new Date())).toBeNull();
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  expect(await store.publish("x".repeat(100001))).toBe("REFUSED");
  expect(transaction).not.toHaveBeenCalled();
});

const BEFORE_MIDNIGHT = "2027-01-01T05:59:59.999Z";
const CHICAGO_MIDNIGHT = "2027-01-01T06:00:00.000Z";
const rawAt = (at: string) => JSON.stringify({schemaVersion:1,synthetic:false,sources:{bor:null,assessor:{authority:"cook_county_assessor",sourceUrl:SOURCE,finalUrl:SOURCE,httpStatus:200,retrievedAt:at,sourceUpdatedAt:null,contentSha256:"a".repeat(64),parseStatus:"ok",parserVersion:"ccao-dom/1.0.0"}},townships:Object.fromEntries(TOWNSHIPS.map(t=>[t.slug,{townshipName:t.name,stages:{assessor:null}}]))});
type FakeSql = { text: string; values: unknown[] };
/** In-memory SystemConfig; the database clock follows the faked system clock. */
function memoryDatabase() {
  const rows = new Map<string, string>();
  const $queryRaw = async (sql: FakeSql) => {
    if (sql.text.includes("clock_timestamp")) return [{ now: String(Date.now()) }];
    if (sql.text.includes("pg_advisory_xact_lock")) return [];
    const value = rows.get(String(sql.values[sql.values.length - 1]));
    return value === undefined ? [] : [{ value }];
  };
  const $executeRaw = async (sql: FakeSql) => {
    if (sql.text.includes("INSERT")) rows.set(String(sql.values[1]), String(sql.values[2]));
    else rows.set(String(sql.values[1]), String(sql.values[0]));
    return 1;
  };
  const client = { $queryRaw, $transaction: async (work: Function) => work({ $queryRaw, $executeRaw }) };
  return { rows, client };
}
async function adapterAt(at: string) {
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  const database = memoryDatabase();
  jest.resetModules();
  jest.doMock("@/lib/db", () => ({ __esModule: true, prisma: database.client }));
  const storeModule = await import("@/lib/deadlines/informational-snapshot-store");
  jest.useFakeTimers().setSystemTime(new Date(at));
  const store = (await storeModule.informationalSnapshotStore())!;
  const reader = (await storeModule.informationalSnapshotReader())!;
  return { ...database, store, reader };
}
afterEach(() => { jest.useRealTimers(); });

test("reads select the Chicago-year key on both sides of midnight and never query other years", async () => {
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  expect(INFORMATIONAL_SNAPSHOT_KEY).toBe("ot:informational-assessor:2026:v1");
  expect(INFORMATIONAL_SNAPSHOT_KEY_2027).toBe("ot:informational-assessor:2027:v1");
  const { store, query } = setup();
  await store.read(new Date(BEFORE_MIDNIGHT));
  await store.read(new Date(CHICAGO_MIDNIGHT));
  expect(query.mock.calls.map(([sql]) => sql.values)).toEqual([[100001, INFORMATIONAL_SNAPSHOT_KEY], [100001, INFORMATIONAL_SNAPSHOT_KEY_2027]]);
  query.mockClear();
  expect(await store.read(new Date("2026-01-01T05:59:59.999Z"))).toBeNull();
  expect(await store.read(new Date("2028-01-01T06:00:00.000Z"))).toBeNull();
  expect(query).not.toHaveBeenCalled();
});
test("rollover uses a separate snapshot and matching barrier while preserving 2026", async () => {
  const { rows, store, reader } = await adapterAt(BEFORE_MIDNIGHT);
  const raw2026 = rawAt(BEFORE_MIDNIGHT);
  const first = (await store.begin())!;
  expect(await store.publish(raw2026)).toBe("PUBLISHED");
  expect(await store.complete(first, raw2026)).toBe(true);
  expect(await reader.read(new Date())).not.toBeNull();
  const marker2026 = rows.get(`${INFORMATIONAL_SNAPSHOT_KEY}:attempt`);

  jest.setSystemTime(new Date(CHICAGO_MIDNIGHT));
  expect(await reader.read(new Date())).toBeNull();
  const raw2027 = rawAt(CHICAGO_MIDNIGHT);
  const second = (await store.begin())!;
  expect(await store.publish(raw2027)).toBe("PUBLISHED");
  expect(await reader.read(new Date())).toBeNull();
  expect(await store.complete(second, raw2027)).toBe(true);
  expect((await reader.read(new Date()))?.sources.assessor?.retrievedAt).toBe(CHICAGO_MIDNIGHT);
  expect((await store.read(new Date()))?.sources.assessor?.retrievedAt).toBe(CHICAGO_MIDNIGHT);
  expect(rows.get(INFORMATIONAL_SNAPSHOT_KEY)).toBe(raw2026);
  expect(rows.get(`${INFORMATIONAL_SNAPSHOT_KEY}:attempt`)).toBe(marker2026);
  expect([...rows.keys()].sort()).toEqual([
    INFORMATIONAL_SNAPSHOT_KEY, `${INFORMATIONAL_SNAPSHOT_KEY}:attempt`,
    INFORMATIONAL_SNAPSHOT_KEY_2027, `${INFORMATIONAL_SNAPSHOT_KEY_2027}:attempt`,
  ].sort());
  // A ready 2026 marker cannot authorize 2027 bytes.
  rows.delete(`${INFORMATIONAL_SNAPSHOT_KEY_2027}:attempt`);
  expect(await reader.read(new Date())).toBeNull();
});
test("an attempt begun in 2026 cannot complete a 2027 snapshot", async () => {
  const { store, reader } = await adapterAt(BEFORE_MIDNIGHT);
  const attempt = (await store.begin())!;
  jest.setSystemTime(new Date(CHICAGO_MIDNIGHT));
  const raw = rawAt(CHICAGO_MIDNIGHT);
  expect(await store.publish(raw)).toBe("PUBLISHED");
  expect(await store.complete(attempt, raw)).toBe(false);
  expect(await reader.read(new Date())).toBeNull();
});
test("2026 evidence cannot publish or complete once Chicago reaches 2027", async () => {
  const { rows, store } = await adapterAt(BEFORE_MIDNIGHT);
  const raw = rawAt(BEFORE_MIDNIGHT);
  const attempt = (await store.begin())!;
  jest.setSystemTime(new Date(CHICAGO_MIDNIGHT));
  expect(await store.publish(raw)).toBe("REFUSED");
  expect(await store.complete(attempt, raw)).toBe(false);
  expect([...rows.keys()]).toEqual([`${INFORMATIONAL_SNAPSHOT_KEY}:attempt`]);
});
test("wrong-year content already under the 2027 key refuses reads and publication", async () => {
  const { rows, store } = await adapterAt(CHICAGO_MIDNIGHT);
  const wrong = rawAt(BEFORE_MIDNIGHT);
  rows.set(INFORMATIONAL_SNAPSHOT_KEY_2027, wrong);
  expect(await store.read(new Date())).toBeNull();
  expect(await store.publish(rawAt(CHICAGO_MIDNIGHT))).toBe("REFUSED");
  expect(rows.get(INFORMATIONAL_SNAPSHOT_KEY_2027)).toBe(wrong);
});

test("publication compares an explicit DB epoch rather than timezone-sensitive driver dates", async () => {
  process.env.OT_INFORMATIONAL_DEADLINE_REFRESH_ENABLED = "true";
  const at = "2026-09-12T08:22:00.000Z";
  const raw = JSON.stringify({schemaVersion:1,synthetic:false,sources:{bor:null,assessor:{authority:"cook_county_assessor",sourceUrl:SOURCE,finalUrl:SOURCE,httpStatus:200,retrievedAt:at,sourceUpdatedAt:null,contentSha256:"a".repeat(64),parseStatus:"ok",parserVersion:"ccao-dom/1.0.0"}},townships:Object.fromEntries(TOWNSHIPS.map(t=>[t.slug,{townshipName:t.name,stages:{assessor:null}}]))});
  const execute = jest.fn().mockResolvedValue(1);
  let clock = String(Date.parse(at) + 1);
  const query = jest.fn(async (sql: {text:string}) => sql.text.includes("clock_timestamp") ? [{now:clock}] : []);
  const client = {$queryRaw:query,$transaction:async(work:Function)=>work({$queryRaw:query,$executeRaw:execute})} as unknown as InformationalSnapshotClient;
  const store = createInformationalSnapshotStore(client);
  expect(await store.publish(raw)).toBe("PUBLISHED");
  expect(query.mock.calls.find(([sql])=>sql.text.includes("clock_timestamp"))?.[0].text).toContain("extract(epoch FROM clock_timestamp())");
  execute.mockClear();clock = "2026-09-12T03:22:00Z";
  expect(await store.publish(raw)).toBe("REFUSED");expect(execute).not.toHaveBeenCalled();
});
