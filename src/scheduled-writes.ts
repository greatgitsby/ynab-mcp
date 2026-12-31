import { z } from "zod";
import { dateParam } from "./schemas";
import { accountRefs, categoryRefs, resolveOne, type Named } from "./resolve";
import {
  FLAG_COLORS,
  SCHEDULED_FREQUENCIES,
  type SaveScheduledTransaction,
  type YnabClient,
} from "./ynab";

export const frequencyParam = z
  .enum(SCHEDULED_FREQUENCIES)
  .describe('How often it repeats; "never" means once.');

export const scheduledDateParam = dateParam.describe(
  "The next occurrence, YYYY-MM-DD. YNAB accepts from a week ago to five years ahead.",
);

export const amountParam = z
  .number()
  .int()
  .describe("Signed milliunits: a bill is negative, income positive.");

export const SCHEDULED_FIELDS = {
  account_id: z.string().optional(),
  account_name: z
    .string()
    .optional()
    .describe("Stands in for account_id; must match exactly one account."),
  payee_id: z
    .string()
    .nullable()
    .optional()
    .describe(
      "For a transfer, the other account's transfer_payee_id from list_accounts.",
    ),
  payee_name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "YNAB uses the payee with this name, or creates one. Check list_payees first.",
    ),
  category_id: z.string().nullable().optional(),
  category_name: z
    .string()
    .optional()
    .describe(
      'Stands in for category_id: "Electric" or "Group: Name"; must match exactly one category.',
    ),
  memo: z.string().max(500).nullable().optional(),
  flag_color: z.enum(FLAG_COLORS).nullable().optional(),
};

const FieldsSchema = z.object(SCHEDULED_FIELDS);
type Fields = z.infer<typeof FieldsSchema> & {
  date?: string;
  frequency?: string;
  amount_milliunits?: number;
};

const PAIRS = [
  ["account_id", "account_name"],
  ["payee_id", "payee_name"],
  ["category_id", "category_name"],
] as const;

export const oneRefEach = (v: Fields, ctx: z.RefinementCtx) => {
  for (const [id, name] of PAIRS) {
    if (v[id] !== undefined && v[name] !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: `Give ${id} or ${name}, not both.`,
        path: [name],
      });
    }
  }
};

export interface Refs {
  accounts: Named[];
  categories: Named[];
}

export const fetchRefs = async (
  client: YnabClient,
  planId: string,
  inputs: Fields[],
): Promise<Refs> => {
  const [accounts, categories] = await Promise.all([
    inputs.some((i) => i.account_name !== undefined)
      ? client.listAccounts(planId).then((r) => accountRefs(r.data.accounts))
      : [],
    inputs.some((i) => i.category_name !== undefined)
      ? client
          .listCategories(planId)
          .then((r) => categoryRefs(r.data.category_groups))
      : [],
  ]);
  return { accounts, categories };
};

// Sends only the fields given: YNAB's PUT keeps the rest.
export const saveBody = (
  input: Fields,
  refs: Refs,
): { body: SaveScheduledTransaction } | { error: string } => {
  const errors: string[] = [];
  const lookup = (items: Named[], name: string, kind: string) => {
    const r = resolveOne(items, name, kind);
    if (r.ok) return r.matches[0].id;
    errors.push(r.error);
    return undefined;
  };
  const body: SaveScheduledTransaction = {};
  if (input.account_id !== undefined) body.account_id = input.account_id;
  if (input.account_name !== undefined) {
    body.account_id = lookup(refs.accounts, input.account_name, "account");
  }
  if (input.category_id !== undefined) body.category_id = input.category_id;
  if (input.category_name !== undefined) {
    body.category_id = lookup(refs.categories, input.category_name, "category");
  }
  if (input.payee_id !== undefined) body.payee_id = input.payee_id;
  // YNAB reads payee_name only when payee_id is null; otherwise an update
  // keeps the old payee without an error.
  if (input.payee_name !== undefined) {
    body.payee_id = null;
    body.payee_name = input.payee_name;
  }
  if (input.date !== undefined) body.date = input.date;
  if (input.frequency !== undefined) body.frequency = input.frequency;
  if (input.amount_milliunits !== undefined)
    body.amount = input.amount_milliunits;
  if (input.memo !== undefined) body.memo = input.memo;
  if (input.flag_color !== undefined) body.flag_color = input.flag_color;
  return errors.length ? { error: errors.join(" ") } : { body };
};
