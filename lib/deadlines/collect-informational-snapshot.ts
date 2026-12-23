import "server-only";
import { createHash } from "node:crypto";
import type { TownshipSnapshotRow } from "./official-source-state";
import { informationalRefreshEnabled as enabled } from "./informational-flags";
import { decodeInformationalSnapshot, informationalYearAt, INFORMATIONAL_PARSER_VERSION, INFORMATIONAL_SOURCE_URL, INFORMATIONAL_YEAR, type InformationalYear } from "./informational-snapshot";

export const MAX_ASSESSOR_HTML_BYTES = 500_000;
const sourceBodies = new WeakMap<object, Buffer>();
type Inputs = {
  fetchSource: typeof fetch;
  parseHtml: (html: string, year: number) => Record<string, TownshipSnapshotRow>;
  now: () => Date;
};
/** Capture with source bytes, usable by commerce, so it remains limited to 2026. */
export async function collectOfficialDeadlineCapture(inputs: Inputs) {
  return captureCalendar(inputs, [INFORMATIONAL_YEAR]);
}

/** Runtime route supplies fixed trusted adapters, never request-shaped dependencies. */
async function captureCalendar({ fetchSource, parseHtml, now }: Inputs, years: readonly InformationalYear[]) {
  if (!enabled()) return null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const started = now();
    const year = informationalYearAt(started);
    if (year === null || !years.includes(year)) return null;
    const startedAt = started.toISOString();
    const response = await fetchSource(INFORMATIONAL_SOURCE_URL, {
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
    });
    if (!response.body) return null;
    reader = response.body.getReader();
    if (response.status !== 200 || response.url !== INFORMATIONAL_SOURCE_URL ||
      !/^text\/html(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(response.headers.get("content-type")?.trim() ?? "")) return null;
    const chunks: Buffer[] = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_ASSESSOR_HTML_BYTES) return null;
      chunks.push(Buffer.from(value));
    }
    if (!size || !enabled()) return null;
    const bytes = Buffer.concat(chunks);
    const townships = parseHtml(new TextDecoder("utf-8", { fatal: true }).decode(bytes), year);
    const snapshot = { schemaVersion: 1, synthetic: false, sources: { bor: null, assessor: {
      authority: "cook_county_assessor", sourceUrl: INFORMATIONAL_SOURCE_URL, finalUrl: response.url,
      httpStatus: 200, retrievedAt: startedAt, sourceUpdatedAt: null,
      contentSha256: createHash("sha256").update(bytes).digest("hex"),
      parseStatus: "ok", parserVersion: INFORMATIONAL_PARSER_VERSION,
    } }, townships };
    const decoded = enabled()
      ? decodeInformationalSnapshot(JSON.stringify(snapshot), now()) : null;
    return decoded ? { snapshot: decoded, sourceBody: bytes } : null;
  } catch { return null; }
  finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      try { reader.releaseLock(); } catch { /* Cleanup cannot turn refusal into a raw error. */ }
    }
  }
}

/** Informational projection for 2026 or 2027; source bytes are retained for commerce only in 2026. */
export async function collectInformationalSnapshot(inputs: Inputs) {
  const capture = await captureCalendar(inputs, [INFORMATIONAL_YEAR, 2027]);
  if (!capture) return null;
  if (informationalYearAt(new Date(capture.snapshot.sources.assessor!.retrievedAt)) === INFORMATIONAL_YEAR) {
    sourceBodies.set(capture.snapshot, capture.sourceBody);
  }
  return capture.snapshot;
}

/** Source bytes paired in-process with a validated 2026 snapshot returned above; null for 2027. */
export function sourceBodyForSnapshot(snapshot: object): Buffer | null {
  return sourceBodies.get(snapshot) ?? null;
}
