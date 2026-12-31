import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { categoryId, plan } from "./harness";
import { CATEGORIES, TRANSACTIONS } from "./fixtures/subscription-scan";
import { SCHEDULED } from "./fixtures/scheduled-bills";

const p = plan(TRANSACTIONS, CATEGORIES, {
  scheduled: SCHEDULED,
  canWrite: true,
});
beforeEach(() => p.install());
afterEach(() => p.uninstall());

describe("setting up recurring bills", () => {
  test("a bill is created from the names the user says, without emoji", async () => {
    const r = await p.call("create_scheduled_transactions", {
      scheduled_transactions: [
        {
          account_name: "apple card",
          payee_name: "Google",
          category_name: "google one",
          date: "2026-12-03",
          frequency: "monthly",
          amount_milliunits: -2990,
        },
      ],
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.structured.results[0].ok, r.text).toBe(true);
    expect(p.writes()).toEqual([
      {
        method: "POST",
        path: "/scheduled_transactions",
        body: {
          scheduled_transaction: expect.objectContaining({
            account_id: "a-apple-card",
            category_id: categoryId("Google One"),
            payee_name: "Google",
            amount: -2990,
            frequency: "monthly",
          }),
        },
      },
    ]);
    const listed = await p.call("list_scheduled_transactions", {});
    expect(listed.text, "the new bill shows up in the list").toContain(
      "2026-12-03 -$2.99 Google",
    );
  });

  test("a price change edits the amount and keeps the rest", async () => {
    const r = await p.call("update_scheduled_transactions", {
      updates: [
        { scheduled_transaction_id: "st-netflix", amount_milliunits: -17990 },
      ],
    });
    expect(r.isError, r.text).toBe(false);
    expect(p.writes().map((w) => w.body)).toEqual([
      { scheduled_transaction: { amount: -17990 } },
    ]);
    expect(r.structured.results[0].after).toMatchObject({
      amount: -17990,
      memo: "standard plan",
      category_id: categoryId("🎥 Netflix"),
    });
    expect(r.text).toContain("was: 2026-12-09 -$15.49 Netflix");
  });

  test("a cancelled subscription is previewed before it is deleted", async () => {
    const preview = await p.call("delete_scheduled_transactions", {
      scheduled_transaction_ids: ["st-hbo"],
    });
    expect(preview.isError, preview.text).toBe(false);
    expect(p.writes(), "a preview writes nothing").toEqual([]);
    expect(preview.text).toContain("-$16.99 HBO Max");

    await p.call("delete_scheduled_transactions", {
      scheduled_transaction_ids: ["st-hbo"],
      apply: true,
    });
    const listed = await p.call("list_scheduled_transactions", {});
    expect(listed.text).not.toContain("HBO Max");
    expect(listed.text).toContain("Netflix");
  });
});
