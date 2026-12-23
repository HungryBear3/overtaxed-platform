import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { collectInformationalSnapshot, sourceBodyForSnapshot } from "@/lib/deadlines/collect-informational-snapshot";
import { parseInformationalAssessorHtml } from "@/lib/deadlines/assessor-calendar-parser";
import { informationalSnapshotStore } from "@/lib/deadlines/informational-snapshot-store";
import { commerceSnapshotStore } from "@/lib/deadlines/commerce-snapshot-store";
import { informationalRefreshEnabled } from "@/lib/deadlines/informational-flags";
import { INFORMATIONAL_YEAR, informationalYearAt } from "@/lib/deadlines/informational-snapshot";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
// Refresh is write-only capability: refused in Preview read-only mode even if the refresh flag is true.
const enabled = () => informationalRefreshEnabled();
const commerceEnabled = () => process.env.OT_COMMERCE_DEADLINE_SNAPSHOT_ENABLED === "true";
const reply = (status: string, code = 200) => NextResponse.json({ status }, { status: code, headers: { "Cache-Control": "no-store" } });
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32 || /\s/.test(secret)) return reply("unauthorized", 401);
  const auth = request.headers.get("authorization") ?? "";
  const hash = (value: string) => createHash("sha256").update(value).digest();
  if (!timingSafeEqual(hash(auth), hash(`Bearer ${secret}`))) return reply("unauthorized", 401);
  if (!enabled()) return reply("disabled");
  try {
    const store = await informationalSnapshotStore();
    if (!store || !enabled()) return reply("unavailable", 503);
    const attempt = await store.begin();
    if (!attempt || !enabled()) return reply("refused", 503);
    const snapshot = await collectInformationalSnapshot({ fetchSource: fetch, parseHtml: parseInformationalAssessorHtml, now: () => new Date() });
    if (!snapshot || !enabled()) return reply("refused", 503);
    // The retrieval's Chicago year decides whether commerce is involved. A capture
    // that crossed the year boundary is refused; the next run collects afresh.
    const year = informationalYearAt(new Date(snapshot.sources.assessor?.retrievedAt ?? NaN));
    if (year === null || year !== informationalYearAt(new Date())) return reply("refused", 503);
    const feedsCommerce = year === INFORMATIONAL_YEAR;
    // Commerce is the stricter authority. Publish it first so a public calendar
    // can never advance while checkout still relies on older evidence. An
    // identical retry is accepted by the commerce store as UNCHANGED, allowing
    // the informational side to reconcile after a partial failure.
    // Only 2026 feeds commerce; 2027 is informational and never opens its store.
    const commerce = feedsCommerce ? await commerceSnapshotStore() : null;
    const sourceBody = feedsCommerce ? sourceBodyForSnapshot(snapshot) : null;
    if (feedsCommerce && commerceEnabled() && (!commerce || !sourceBody)) return reply("refused", 503);
    const commerceResult = commerce && sourceBody
      ? await commerce.publish(snapshot, sourceBody, new Date())
      : null;
    if (commerceResult === "REFUSED") return reply("refused", 503);
    const result = await store.publish(JSON.stringify(snapshot));
    if (result === "REFUSED" || !enabled() || !await store.complete(attempt, JSON.stringify(snapshot))) {
      return reply(commerceResult === "PUBLISHED" ? "partial" : "refused", 503);
    }
    return enabled() ? reply(result.toLowerCase()) : reply("refused", 503);
  } catch { return reply("unavailable", 503); }
}
