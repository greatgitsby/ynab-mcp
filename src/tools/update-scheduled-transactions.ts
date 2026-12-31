import { z } from "zod";
import { planIdParam } from "../schemas";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ScheduledTransaction, YnabClient } from "../ynab";
import { ScheduledTransactionSchema } from "../wire";
import {
  errorMessage,
  fmtScheduledLine,
  handleError,
  result,
  scopeDeniedError,
} from "../format";
import type { Props } from "../ynab-auth";
import {
  SCHEDULED_FIELDS,
  amountParam,
  fetchRefs,
  frequencyParam,
  oneRefEach,
  saveBody,
  scheduledDateParam,
  type Refs,
} from "../scheduled-writes";

const UpdateScheduledSchema = z
  .object({
    scheduled_transaction_id: z.string(),
    ...SCHEDULED_FIELDS,
    date: scheduledDateParam.optional(),
    frequency: frequencyParam.optional(),
    amount_milliunits: amountParam.optional(),
  })
  .superRefine(oneRefEach);
type UpdateScheduledInput = z.infer<typeof UpdateScheduledSchema>;

const ResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    scheduled_transaction_id: z.string(),
    before: ScheduledTransactionSchema,
    after: ScheduledTransactionSchema,
  }),
  z.object({
    ok: z.literal(false),
    scheduled_transaction_id: z.string(),
    error: z.string(),
  }),
]);

const UpdateScheduledResultSchema = z.object({
  results: z.array(ResultSchema),
});
type UpdateScheduledResult = z.infer<typeof UpdateScheduledResultSchema>;

const planUpdate = (
  input: UpdateScheduledInput,
  live: Map<string, ScheduledTransaction>,
  refs: Refs,
) => {
  const before = live.get(input.scheduled_transaction_id);
  if (!before) return { error: "No such scheduled transaction." };
  // A PUT can't carry subtransactions, so YNAB could drop the split.
  if (before.subtransactions.some((s) => !s.deleted)) {
    return {
      error:
        "Is a split; YNAB's API can't write split scheduled transactions, so the user edits it in YNAB.",
    };
  }
  const planned = saveBody(input, refs);
  if ("error" in planned) return planned;
  if (!Object.keys(planned.body).length) return { error: "Nothing to change." };
  return { before, body: planned.body };
};

const updateScheduled = async (
  client: YnabClient,
  planId: string,
  inputs: UpdateScheduledInput[],
): Promise<UpdateScheduledResult> => {
  // YNAB's PUT edits a deleted scheduled transaction with a 200, so check
  // against the live list instead.
  const [listed, refs] = await Promise.all([
    client.listScheduledTransactions(planId),
    fetchRefs(client, planId, inputs),
  ]);
  const live = new Map(
    listed.data.scheduled_transactions
      .filter((s) => !s.deleted)
      .map((s) => [s.id, s]),
  );
  const results: UpdateScheduledResult["results"] = [];
  for (const input of inputs) {
    const id = input.scheduled_transaction_id;
    const planned = planUpdate(input, live, refs);
    if ("error" in planned) {
      results.push({
        ok: false,
        scheduled_transaction_id: id,
        error: planned.error,
      });
      continue;
    }
    try {
      const { data } = await client.updateScheduledTransaction(
        planId,
        id,
        planned.body,
      );
      results.push({
        ok: true,
        scheduled_transaction_id: id,
        before: planned.before,
        after: data.scheduled_transaction,
      });
      live.set(id, data.scheduled_transaction);
    } catch (e) {
      results.push({
        ok: false,
        scheduled_transaction_id: id,
        error: errorMessage(e),
      });
    }
  }
  return { results };
};

const renderUpdateScheduled = (
  out: UpdateScheduledResult,
  iso: string,
): string => {
  const n = out.results.length;
  const okCount = out.results.filter((r) => r.ok).length;
  const errCount = n - okCount;
  const errs = errCount
    ? ` (${errCount} error${errCount === 1 ? "" : "s"})`
    : "";
  const header = `## Updated ${okCount} / ${n} scheduled transaction${n === 1 ? "" : "s"}${errs}`;
  const lines = out.results.flatMap((r) =>
    r.ok
      ? [
          `- [ok] id ${r.scheduled_transaction_id}`,
          `  - was: ${fmtScheduledLine(r.before, iso)}`,
          `  - now: ${fmtScheduledLine(r.after, iso)}`,
        ]
      : [`- [error] ${r.scheduled_transaction_id}: ${r.error}`],
  );
  return [header, ...lines].join("\n");
};

const DESCRIPTION =
  "Edit one or more existing scheduled transactions: account, next date, frequency, amount, " +
  "payee, category, memo, or flag. Send only the fields to change; the rest stay as they are, " +
  "and null clears a category, payee, memo, or flag. Changing `date` sets the next occurrence " +
  "and restarts the series from it. Accounts and categories may be given by name. Find ids " +
  "with list_scheduled_transactions and include_ids. YNAB's API can't write split scheduled " +
  "transactions, so those are refused. The response shows each one before and after. " +
  "Requires write access; a read-only connection must be reconnected to use this tool.";

export const registerUpdateScheduledTransactions = (
  server: McpServer,
  getClient: () => YnabClient,
  getProps: () => Props,
) => {
  server.registerTool(
    "update_scheduled_transactions",
    {
      title: "Update Scheduled Transactions",
      description: DESCRIPTION,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        plan_id: planIdParam,
        updates: z.array(UpdateScheduledSchema).min(1).max(50),
      },
    },
    async ({ plan_id, updates }) => {
      if (!getProps().canWrite) return scopeDeniedError();
      try {
        const c = getClient();
        const iso = await c.planIso(plan_id);
        const out = await updateScheduled(c, plan_id, updates);
        return result(renderUpdateScheduled(out, iso), out);
      } catch (e) {
        return handleError(e);
      }
    },
  );
};
