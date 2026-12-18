/**
 * Year-boundary coverage for the Chicago three-business-day checkout cutoff.
 *
 * Pinned separately from business-days.test.ts so the 2026-only holiday guard
 * cannot be relaxed as a side effect of edits elsewhere.
 *
 * No holiday is asserted for 2027. The only real holiday dates exercised are
 * those already in COOK_COUNTY_OBSERVED_HOLIDAYS_2026. Every 2027 date that
 * appears in a holiday set below is SYNTHETIC. It is injected to prove that the
 * guard ignores injected sets. It is not a claim that the county observes it.
 */
import {
  COOK_COUNTY_OBSERVED_HOLIDAYS_2026,
  MIN_BUSINESS_DAYS_BEFORE_CLOSE,
  NO_HOLIDAY_AUTHORITY,
  businessDaysBetween,
  chicagoCalendarDay,
  evaluateCheckoutBusinessDayCutoff,
} from "@/lib/checkout/business-days";

const at = (iso: string) => Date.parse(iso);

// Synthetic sets only. None of these is, or stands in for, an official 2027 calendar.
const SYNTHETIC_HOLIDAY_SETS: ReadonlyArray<ReadonlySet<string>> = [
  NO_HOLIDAY_AUTHORITY,
  new Set<string>(["2027-01-04"]),
  new Set<string>(["2026-12-29", "2027-01-05", "2027-01-06"]),
  new Set<string>([...COOK_COUNTY_OBSERVED_HOLIDAYS_2026, "2027-01-07"]),
];

describe("the 2026 holiday authority is year-bounded", () => {
  it("contains only 2026 dates", () => {
    expect(COOK_COUNTY_OBSERVED_HOLIDAYS_2026.size).toBe(14);
    for (const day of COOK_COUNTY_OBSERVED_HOLIDAYS_2026) {
      expect(day.startsWith("2026-")).toBe(true);
    }
  });

  it("would overstate 2027 runway if applied, which is why the guard exists", () => {
    // Wed 2026-12-30 -> Tue 2027-01-05 is Thu 31, Fri 1, Mon 4, Tue 5 (weekday arithmetic only).
    expect(businessDaysBetween("2026-12-30", "2027-01-05")).toBe(4);
    expect(
      businessDaysBetween(
        "2026-12-30",
        "2027-01-05",
        COOK_COUNTY_OBSERVED_HOLIDAYS_2026,
      ),
    ).toBe(4);
    // Synthetic only: the arithmetic honours an injected 2027 date.
    expect(
      businessDaysBetween("2026-12-30", "2027-01-05", new Set(["2027-01-04"])),
    ).toBe(3);
  });
});

describe("the cutoff at the end of 2026 (Chicago, CST UTC-6)", () => {
  it("applies the 2026 county set by default", () => {
    // Wed 2026-12-23 09:00 CST, closing Mon 2026-12-28:
    // Thu 24, Fri 25 (in the 2026 set), Mon 28.
    const now = at("2026-12-23T15:00:00.000Z");
    expect(
      evaluateCheckoutBusinessDayCutoff({ closeDate: "2026-12-28", now }),
    ).toMatchObject({
      allowed: false,
      reason: "insufficient_business_days",
      businessDaysRemaining: 2,
    });
    expect(
      evaluateCheckoutBusinessDayCutoff({
        closeDate: "2026-12-28",
        now,
        holidays: NO_HOLIDAY_AUTHORITY,
      }),
    ).toMatchObject({ allowed: true, businessDaysRemaining: 3 });
  });

  it("allows the last 2026 window with exactly three business days", () => {
    // Mon 2026-12-28 09:00 CST, closing Thu 2026-12-31: Tue, Wed, Thu.
    const now = at("2026-12-28T15:00:00.000Z");
    expect(
      evaluateCheckoutBusinessDayCutoff({ closeDate: "2026-12-31", now }),
    ).toMatchObject({
      allowed: true,
      businessDaysRemaining: 3,
      evaluatedChicagoDay: "2026-12-28",
      closeDay: "2026-12-31",
    });
    expect(
      evaluateCheckoutBusinessDayCutoff({ closeDate: "2026-12-30", now }),
    ).toMatchObject({
      allowed: false,
      reason: "insufficient_business_days",
      businessDaysRemaining: 2,
    });
  });

  it("reads the Chicago day, not the UTC year", () => {
    // 2027-01-01T05:00Z is 23:00 CST on Thu 2026-12-31.
    const now = at("2027-01-01T05:00:00.000Z");
    expect(new Date(now).toISOString().slice(0, 4)).toBe("2027");
    expect(chicagoCalendarDay(now)).toBe("2026-12-31");
    expect(
      evaluateCheckoutBusinessDayCutoff({ closeDate: "2026-12-31", now }),
    ).toMatchObject({
      allowed: false,
      reason: "insufficient_business_days",
      businessDaysRemaining: 0,
      evaluatedChicagoDay: "2026-12-31",
    });
  });
});

describe("crossing into 2027 is denied until an official 2027 source is verified", () => {
  it("denies a 2027 close date despite ample weekday runway", () => {
    // Mon 2026-12-28 -> Mon 2027-01-04 is five weekdays (no holiday claim made).
    const now = at("2026-12-28T15:00:00.000Z");
    expect(businessDaysBetween("2026-12-28", "2027-01-04")).toBe(5);
    expect(
      evaluateCheckoutBusinessDayCutoff({ closeDate: "2027-01-04", now }),
    ).toEqual({
      allowed: false,
      reason: "unsupported_holiday_calendar",
      businessDaysRemaining: null,
      evaluatedChicagoDay: "2026-12-28",
      closeDay: "2027-01-04",
    });
  });

  it("ignores every injected synthetic set and every minimum", () => {
    const now = at("2026-12-21T15:00:00.000Z");
    for (const holidays of SYNTHETIC_HOLIDAY_SETS) {
      for (const minimumBusinessDays of [
        0,
        1,
        MIN_BUSINESS_DAYS_BEFORE_CLOSE,
      ]) {
        expect(
          evaluateCheckoutBusinessDayCutoff({
            closeDate: "2027-02-26",
            now,
            holidays,
            minimumBusinessDays,
          }),
        ).toEqual({
          allowed: false,
          reason: "unsupported_holiday_calendar",
          businessDaysRemaining: null,
          evaluatedChicagoDay: "2026-12-21",
          closeDay: "2027-02-26",
        });
      }
    }
  });

  it("flips at the Chicago new-year midnight", () => {
    const lastOf2026 = at("2027-01-01T05:59:59.999Z");
    const firstOf2027 = at("2027-01-01T06:00:00.000Z");
    expect(chicagoCalendarDay(lastOf2026)).toBe("2026-12-31");
    expect(chicagoCalendarDay(firstOf2027)).toBe("2027-01-01");
    expect(
      evaluateCheckoutBusinessDayCutoff({
        closeDate: "2027-01-08",
        now: lastOf2026,
      }),
    ).toMatchObject({
      allowed: false,
      reason: "unsupported_holiday_calendar",
      evaluatedChicagoDay: "2026-12-31",
    });
    expect(
      evaluateCheckoutBusinessDayCutoff({
        closeDate: "2027-01-08",
        now: firstOf2027,
      }),
    ).toMatchObject({
      allowed: false,
      reason: "unsupported_holiday_calendar",
      evaluatedChicagoDay: "2027-01-01",
    });
    // A 2026 close date seen from 2027 is already past. That is decided before the calendar guard.
    expect(
      evaluateCheckoutBusinessDayCutoff({
        closeDate: "2026-12-31",
        now: firstOf2027,
      }),
    ).toMatchObject({
      allowed: false,
      reason: "window_already_closed",
      businessDaysRemaining: 0,
    });
  });

  it("denies an interval entirely inside 2027", () => {
    const now = at("2027-01-04T15:00:00.000Z");
    expect(chicagoCalendarDay(now)).toBe("2027-01-04");
    for (const holidays of [undefined, ...SYNTHETIC_HOLIDAY_SETS]) {
      expect(
        evaluateCheckoutBusinessDayCutoff({
          closeDate: "2027-01-29",
          now,
          holidays,
        }),
      ).toMatchObject({
        allowed: false,
        reason: "unsupported_holiday_calendar",
        businessDaysRemaining: null,
      });
    }
  });

  it("still fails closed on a missing or malformed close date in 2027", () => {
    const now = at("2027-01-04T15:00:00.000Z");
    expect(
      evaluateCheckoutBusinessDayCutoff({ closeDate: null, now }),
    ).toMatchObject({ allowed: false, reason: "close_date_missing" });
    // 2027 is not a leap year.
    expect(
      evaluateCheckoutBusinessDayCutoff({ closeDate: "2027-02-29", now }),
    ).toMatchObject({ allowed: false, reason: "close_date_invalid" });
  });

  it("never allows a close date past the year boundary in a sweep", () => {
    // From Mon 2026-12-21 09:00 CST, sweep close dates to Fri 2027-01-15.
    const now = at("2026-12-21T15:00:00.000Z");
    const expected2026: Record<string, boolean> = {
      "2026-12-21": false, // closes today: 0
      "2026-12-22": false, // 1
      "2026-12-23": false, // 2
      "2026-12-24": true, // 3
      "2026-12-25": true, // 3 (Fri 25 is in the 2026 set)
      "2026-12-26": true,
      "2026-12-27": true,
      "2026-12-28": true,
      "2026-12-29": true,
      "2026-12-30": true,
      "2026-12-31": true,
    };
    let checked2026 = 0;
    let denied2027 = 0;
    for (let step = 0; step <= 25; step += 1) {
      const day = new Date(
        Date.parse("2026-12-21T00:00:00Z") + step * 86_400_000,
      )
        .toISOString()
        .slice(0, 10);
      const decision = evaluateCheckoutBusinessDayCutoff({
        closeDate: day,
        now,
      });
      if (day.startsWith("2027-")) {
        expect(decision).toMatchObject({
          allowed: false,
          reason: "unsupported_holiday_calendar",
        });
        denied2027 += 1;
      } else {
        expect(decision.allowed).toBe(expected2026[day]);
        checked2026 += 1;
      }
    }
    expect(checked2026).toBe(11);
    expect(denied2027).toBe(15);
  });
});
