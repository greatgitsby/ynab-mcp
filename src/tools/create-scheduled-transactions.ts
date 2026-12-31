import { z } from "zod";
import { planIdParam } from "../schemas";
import type { McpServer } from "@modelcontextprotocol/server";
import type { NewScheduledTransaction, YnabClient } from "../ynab";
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

const NewScheduledSchema = z
  .object({
    ...SCHEDULED_FIELDS,
    date: scheduledDateParam,
    frequency: frequencyParam,
    amount_milliunits: amountParam,
  })
  .superRefine(oneRefEach);
type NewScheduledInput = z.infer<typeof NewScheduledSchema>;

const ResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    item: z.number().int(),
    scheduled_transaction: ScheduledTransactionSchema,
  }),
  z.object({ ok: z.literal(false), item: z.number().int(), error: z.string() }),
]);

const CreateScheduledResultSchema = z.object({
  results: z.array(ResultSchema),
});
type CreateScheduledResult = z.infer<typeof CreateScheduledResultSchema>;

const newScheduledBody = (
  input: NewScheduledInput,
  refs: Refs,
): { body: NewScheduledTransaction } | { error: string } => {
  const planned = saveBody(input, refs);
  if ("error" in planned) return planned;
  const { account_id } = planned.body;
  if (account_id === undefined)
    return { error: "Give account_id or account_name." };
  return {
    body: {
      ...planned.body,
      account_id,
      date: input.date,
      frequency: input.frequency,
      amount: input.amount_milliunits,
    },
  };
};

const createScheduled = async (
  client: YnabClient,
  planId: string,
  inputs: NewScheduledInput[],
): Promise<CreateScheduledResult> => {
  const refs = await fetchRefs(client, planId, inputs);
  const results: CreateScheduledResult["results"] = [];
  for (const [i, input] of inputs.entries()) {
    const item = i + 1;
    const planned = newScheduledBody(input, refs);
    if ("error" in planned) {
      results.push({ ok: false, item, error: planned.error });
      continue;
    }
    try {
      const { data } = await client.createScheduledTransaction(
        planId,
        planned.body,
      );
      results.push({
        ok: true,
        item,
        scheduled_transaction: data.scheduled_transaction,
      });
    } catch (e) {
      results.push({ ok: false, item, error: errorMessage(e) });
    }
  }
  return { results };
};

const renderCreateScheduled = (
  out: CreateScheduledResult,
  iso: string,
): string => {
  const n = out.results.length;
  const okCount = out.results.filter((r) => r.ok).length;
  const errCount = n - okCount;
  const errs = errCount
    ? ` (${errCount} error${errCount === 1 ? "" : "s"})`
    : "";
  const header = `## Created ${okCount} / ${n} scheduled transaction${n === 1 ? "" : "s"}${errs}`;
  const lines = out.results.map((r) =>
    r.ok
      ? `- [ok] ${fmtScheduledLine(r.scheduled_transaction, iso)} — id ${r.scheduled_transaction.id}`
      : `- [error] item ${r.item}: ${r.error}`,
  );
  return [header, ...lines].join("\n");
};

const DESCRIPTION =
  "Create one or more scheduled transactions: recurring bills, paychecks, and transfers that " +
  "YNAB enters on their date and then repeats at `frequency`. Each needs an account, the date " +
  "of the next occurrence, a frequency, and a signed amount in milliunits (outflows negative). " +
  "Accounts and categories may be given by name. YNAB's API can't create a split scheduled " +
  "transaction or put one in a credit card payment category. Check list_scheduled_transactions " +
  "first: calling this twice creates duplicates. A failed item doesn't stop the rest, and the " +
  "response reports each one. Requires write access; a read-only connection must be " +
  "reconnected to use this tool.";

export const registerCreateScheduledTransactions = (
  server: McpServer,
  getClient: () => YnabClient,
  getProps: () => Props,
) => {
  server.registerTool(
    "create_scheduled_transactions",
    {
      title: "Create Scheduled Transactions",
      description: DESCRIPTION,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        plan_id: planIdParam,
        scheduled_transactions: z.array(NewScheduledSchema).min(1).max(50),
      },
    },
    async ({ plan_id, scheduled_transactions }) => {
      if (!getProps().canWrite) return scopeDeniedError();
      try {
        const c = getClient();
        const iso = await c.planIso(plan_id);
        const out = await createScheduled(c, plan_id, scheduled_transactions);
        return result(renderCreateScheduled(out, iso), out);
      } catch (e) {
        return handleError(e);
      }
    },
  );
};
