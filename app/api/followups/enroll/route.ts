import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import {
  EMAIL_CONSENT_VERSION,
  FOLLOWUP_SOURCE,

  normalizeEmail,

} from "@/lib/followups/config";
import { TOWNSHIPS } from "@/lib/townships";
import { hostFromRequest, isPreviewStubEnabled, marketingGateReason, previewNoopResponseBody } from "@/lib/marketing/preview-gate";

export async function POST(req: NextRequest) {
  const host = hostFromRequest(req);
  if (isPreviewStubEnabled({ host })) {
    return NextResponse.json(previewNoopResponseBody(marketingGateReason({ host })));
  }

  const body = await req.json().catch(() => ({}));
  if (!body || body.emailConsent !== true) {
    return NextResponse.json({ error: "Email consent is required to enroll." }, { status: 400 });
  }
  const email = normalizeEmail(body.email);
  if (!email || body.email.trim().length > 254 || body.smsConsent === true) {
    return NextResponse.json({ error: "Use an email address only for this preference." }, { status: 400 });
  }

  // Preference capture only. Never create a send job, revive an opt-out or
  // silently overwrite consent to a previously submitted preference.
  const label = typeof body.township === "string" ? body.township.trim().replace(/\s+Township$/i, "").toLowerCase() : "";
  const township = TOWNSHIPS.find(t => t.name.toLowerCase() === (label === "lakeview" ? "lake view" : label))?.name ?? null;
  try {
    await prisma.$transaction(async tx => {
      const prior = await tx.freeCheckFollowupSubscriber.findFirst({
        where: { emailNormalized: email, emailSuppressedAt: { not: null } }, select: { id: true },
      });
      if (prior) return;
      await tx.freeCheckFollowupSubscriber.createMany({
        data: { email, emailNormalized: email, emailConsentAt: new Date(),
          emailConsentSource: FOLLOWUP_SOURCE, emailConsentVersion: EMAIL_CONSENT_VERSION, township },
        skipDuplicates: true,
      });
    }, { isolationLevel: "Serializable" });
    return NextResponse.json({ ok: true, status: "received" });
  } catch {
    return NextResponse.json({error: "Could not confirm your preference."}, {status:503});
  }
}
