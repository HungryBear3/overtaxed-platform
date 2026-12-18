/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import HomePage from "@/components/ot-design/HomePage";

const PREVIEW_LABEL = "Sample of the assessment-check report you receive";
const ADDR_PLACEHOLDER = "123 S Sample Ave, La Grange IL";
const ERR = "No Cook County property matched that input.";

const realPayload = {
  success: true,
  outcome: {
    code: "supportive",
    headline: "Appears supportive of closer review",
    allowCheckout: true,
    reason: null,
    showFigures: true,
    showRecordComparison: true,
  },
  subject: { address: "5236 N KENMORE AVE", city: "CHICAGO", zipCode: "60640", township: "Lake View", assessedTotalValue: 37500 },
  compCount: 3,
  avgComparableAssessedValue: 30692,
  appealWindowStatus: { township: "Lake View", status: "open", closeDate: "2027-07-13" },
};

type Reply = { ok: boolean; status: number; json: () => Promise<unknown> };

function installFetch() {
  const pending: Array<(r: Reply) => void> = [];
  const fetchMock = jest.fn(() => new Promise<Reply>((res) => pending.push(res)));
  Object.defineProperty(global, "fetch", { value: fetchMock, writable: true, configurable: true });
  const reply = (i: number, payload: unknown, ok = true, status = 200) =>
    act(async () => {
      pending[i]({ ok, status, json: async () => payload });
      await new Promise((r) => setTimeout(r, 0));
    });
  return { fetchMock, reply };
}

const heroAddress = () => screen.getAllByPlaceholderText(ADDR_PLACEHOLDER)[1];
const typeAddress = (value: string) => fireEvent.change(heroAddress(), { target: { value } });
const submit = () => fireEvent.click(screen.getByRole("button", { name: /check my assessment/i }));
const suppressedWrapper = () => document.querySelector('[data-sample-suppressed="true"]');

describe("homepage first attempt: sample suppression and stale-state guards", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(window, "scrollTo", { value: jest.fn(), writable: true });
  });

  it("shows both samples before any attempt and withdraws both while loading", () => {
    installFetch();
    render(<HomePage />);
    expect(screen.getByLabelText(PREVIEW_LABEL)).toBeTruthy();
    expect(suppressedWrapper()).toBeNull();

    typeAddress("5236 N Kenmore Ave, Chicago IL 60640");
    submit();

    expect(screen.getByText(/Pulling your records/)).toBeTruthy();
    expect(screen.queryByLabelText(PREVIEW_LABEL)).toBeNull();
    expect(suppressedWrapper()).not.toBeNull();
  });

  it("keeps samples withdrawn after an error, and the mode toggle still works and clears the error", async () => {
    const { reply } = installFetch();
    render(<HomePage />);
    typeAddress("1 Nowhere Rd");
    submit();
    await reply(0, { error: ERR }, false, 404);

    expect(screen.getByText(ERR)).toBeTruthy();
    expect(screen.queryByLabelText(PREVIEW_LABEL)).toBeNull();
    expect(suppressedWrapper()).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /I have my PIN instead/ }));
    expect(screen.queryByText(ERR)).toBeNull();
    expect(screen.getByRole("button", { name: /Look up by address instead/ })).toBeTruthy();
    expect(screen.queryByLabelText(PREVIEW_LABEL)).toBeNull();
  });

  it("clears a stale error as soon as the address is edited", async () => {
    const { reply } = installFetch();
    render(<HomePage />);
    typeAddress("1 Nowhere Rd");
    submit();
    await reply(0, { error: ERR }, false, 404);
    expect(screen.getByText(ERR)).toBeTruthy();

    typeAddress("1 Nowhere Rd, Chicago");
    expect(screen.queryByText(ERR)).toBeNull();
  });

  it("drops a response that lands after the address was edited, then renders a fresh one", async () => {
    const { reply } = installFetch();
    render(<HomePage />);
    typeAddress("5236 N Kenmore Ave");
    submit();
    typeAddress("5237 N Kenmore Ave");
    expect(screen.getByRole("button", { name: /check my assessment/i })).toBeTruthy();

    await reply(0, realPayload);
    expect(screen.queryByText(/Your free check ·/i)).toBeNull();

    submit();
    await reply(1, realPayload);
    await waitFor(() => expect(screen.getByText(/Your free check · 5236 N KENMORE AVE/i)).toBeTruthy());
  });

  it("drops a response that lands after the mode was switched", async () => {
    const { reply } = installFetch();
    render(<HomePage />);
    typeAddress("5236 N Kenmore Ave");
    submit();
    fireEvent.click(screen.getByRole("button", { name: /I have my PIN instead/ }));

    await reply(0, realPayload);
    expect(screen.queryByText(/Your free check ·/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Look up by address instead/ })).toBeTruthy();
  });

  it("drops a stale error that lands after the address was edited", async () => {
    const { reply } = installFetch();
    render(<HomePage />);
    typeAddress("1 Nowhere Rd");
    submit();
    typeAddress("2 Nowhere Rd");

    await reply(0, { error: ERR }, false, 404);
    expect(screen.queryByText(ERR)).toBeNull();
  });
});
