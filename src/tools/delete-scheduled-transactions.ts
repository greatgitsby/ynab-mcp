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

const ResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("would_delete"),
    scheduled_transaction: ScheduledTransactionSchema,
  }),
  z.object({
    status: z.literal("deleted"),
    scheduled_transaction: ScheduledTransactionSchema,
  }),
  z.object({
    status: z.literal("failed"),
    scheduled_transaction: ScheduledTransactionSchema,
    error: z.string(),
  }),
  z.object({
    status: z.literal("not_found"),
    scheduled_transaction_id: z.string(),
  }),
]);
type DeleteResult = z.infer<typeof ResultSchema>;

const DeleteScheduledResultSchema = z.object({
  applied: z.boolean(),
  results: z.array(ResultSchema),
});
type DeleteScheduledResult = z.infer<typeof DeleteScheduledResultSchema>;

const planDelete = (
  ids: string[],
  scheduled: ScheduledTransaction[],
): DeleteResult[] => {
  const live = new Map(
    scheduled.filter((s) => !s.deleted).map((s) => [s.id, s]),
  );
  return [...new Set(ids)].map((id) => {
    const st = live.get(id);
    return st
      ? { status: "would_delete", scheduled_transaction: st }
      : { status: "not_found", scheduled_transaction_id: id };
  });
};

const applyDelete = async (
  client: YnabClient,
  planId: string,
  planned: DeleteResult[],
): Promise<DeleteResult[]> => {
  const out: DeleteResult[] = [];
  for (const r of planned) {
    if (r.status !== "would_delete") {
      out.push(r);
      continue;
    }
    const st = r.scheduled_transaction;
    try {
      await client.deleteScheduledTransaction(planId, st.id);
      out.push({ status: "deleted", scheduled_transaction: st });
    } catch (e) {
      out.push({
        status: "failed",
        scheduled_transaction: st,
        error: errorMessage(e),
      });
    }
  }
  return out;
};

const line = (r: DeleteResult, iso: string): string => {
  switch (r.status) {
    case "not_found":
      return `- [error] ${r.scheduled_transaction_id}: no such scheduled transaction.`;
    case "failed":
      return `- [error] ${fmtScheduledLine(r.scheduled_transaction, iso)} — id ${r.scheduled_transaction.id}: ${r.error}`;
    case "would_delete":
    case "deleted": {
      const st = r.scheduled_transaction;
      const split = st.subtransactions.some((s) => !s.deleted)
        ? " (a split: the API can't re-create it)"
        : "";
      const mark = r.status === "deleted" ? "[deleted] " : "";
      return `- ${mark}${fmtScheduledLine(st, iso)} — id ${st.id}${split}`;
    }
  }
};

const renderDeleteScheduled = (
  out: DeleteScheduledResult,
  iso: string,
): string => {
  const count = (status: DeleteResult["status"]) =>
    out.results.filter((r) => r.status === status).length;
  const plural = (n: number) =>
    `${n} scheduled transaction${n === 1 ? "" : "s"}`;
  const lines = [
    out.applied
      ? `## Deleted ${plural(count("deleted"))}`
      : `## Preview: delete ${plural(count("would_delete"))} (nothing changed yet)`,
    ...out.results.map((r) => line(r, iso)),
  ];
  if (!out.applied && count("would_delete")) {
    lines.push(
      "",
      "Show this to the user, then call delete_scheduled_transactions again with apply: true.",
    );
  }
  return lines.join("\n");
};

const DESCRIPTION =
  "Delete one or more scheduled transactions, such as a cancelled bill. Transactions YNAB " +
  "already entered from them stay. By default it only previews, listing each one; show the " +
  "preview to the user, then call again with apply: true. Find ids with " +
  "list_scheduled_transactions and include_ids. A deleted one can be re-created with " +
  "create_scheduled_transactions unless it was a split. Requires write access; a read-only " +
  "connection must be reconnected to use this tool.";

export const registerDeleteScheduledTransactions = (
  server: McpServer,
  getClient: () => YnabClient,
  getProps: () => Props,
) => {
  server.registerTool(
    "delete_scheduled_transactions",
    {
      title: "Delete Scheduled Transactions",
      description: DESCRIPTION,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        plan_id: planIdParam,
        scheduled_transaction_ids: z.array(z.string()).min(1).max(50),
        apply: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "false (default) previews without changing anything; true deletes.",
          ),
      },
    },
    async ({ plan_id, scheduled_transaction_ids, apply }) => {
      if (!getProps().canWrite) return scopeDeniedError();
      try {
        const c = getClient();
        const [iso, { data }] = await Promise.all([
          c.planIso(plan_id),
          c.listScheduledTransactions(plan_id),
        ]);
        const planned = planDelete(
          scheduled_transaction_ids,
          data.scheduled_transactions,
        );
        const out = {
          applied: apply,
          results: apply ? await applyDelete(c, plan_id, planned) : planned,
        };
        return result(renderDeleteScheduled(out, iso), out);
      } catch (e) {
        return handleError(e);
      }
    },
  );
};
