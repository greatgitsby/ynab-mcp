import { z } from "zod";
import { planIdParam } from "../schemas";
import type { McpServer } from "@modelcontextprotocol/server";
import type { CategoryGroup, YnabClient } from "../ynab";
import { handleError, result, scopeDeniedError, errorMessage } from "../format";
import { normalizeName } from "../resolve";
import type { Props } from "../ynab-auth";

// YNAB counts characters, not UTF-16 units: 50 emoji pass, 51 are a 400.
const GroupChangeSchema = z.object({
  category_group_id: z.string(),
  name: z
    .string()
    .trim()
    .min(1)
    .refine((s) => Array.from(s).length <= 50, "At most 50 characters.")
    .describe("The new name, at most 50 characters."),
});
type GroupChange = z.infer<typeof GroupChangeSchema>;

const ResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    category_group_id: z.string(),
    before_name: z.string(),
    after_name: z.string(),
  }),
  z.object({
    ok: z.literal(false),
    category_group_id: z.string(),
    error: z.string(),
  }),
]);
type GroupChangeResult = z.infer<typeof ResultSchema>;

export const UpdateCategoryGroupsResultSchema = z.object({
  results: z.array(ResultSchema),
});
export type UpdateCategoryGroupsResult = z.infer<
  typeof UpdateCategoryGroupsResultSchema
>;

// YNAB refuses these with "internal category groups cannot be updated", but
// its `internal` flag also marks starter-template groups it lets you rename.
const YNAB_GROUPS = new Set([
  "Internal Master Category",
  "Credit Card Payments",
  "Hidden Categories",
]);

export const groupChangeRefusal = (
  change: GroupChange,
  groups: CategoryGroup[],
): { refusal: string } | { group: CategoryGroup } => {
  const group = groups.find(
    (g) => g.id === change.category_group_id && !g.deleted,
  );
  if (!group) return { refusal: "No such category group." };
  if (YNAB_GROUPS.has(group.name)) {
    return {
      refusal: `"${group.name}" is managed by YNAB and can't be renamed.`,
    };
  }
  if (change.name === group.name) return { refusal: "Nothing to change." };
  const want = normalizeName(change.name);
  const taken = groups.find(
    (g) => !g.deleted && g.id !== group.id && normalizeName(g.name) === want,
  );
  if (taken) {
    const hidden = taken.hidden ? ", hidden" : "";
    return {
      refusal: `Category group "${taken.name}" (id ${taken.id}${hidden}) already has that name.`,
    };
  }
  return { group };
};

export const updateCategoryGroups = async (
  client: YnabClient,
  planId: string,
  changes: GroupChange[],
): Promise<UpdateCategoryGroupsResult> => {
  const groups = [
    ...(await client.listCategories(planId)).data.category_groups,
  ];
  const results: GroupChangeResult[] = [];
  for (const change of changes) {
    const checked = groupChangeRefusal(change, groups);
    if ("refusal" in checked) {
      results.push({
        ok: false,
        category_group_id: change.category_group_id,
        error: checked.refusal,
      });
      continue;
    }
    try {
      const { data } = await client.updateCategoryGroup(
        planId,
        change.category_group_id,
        { name: change.name },
      );
      results.push({
        ok: true,
        category_group_id: change.category_group_id,
        before_name: checked.group.name,
        after_name: data.category_group.name,
      });
      const i = groups.indexOf(checked.group);
      groups[i] = { ...checked.group, name: data.category_group.name };
    } catch (e) {
      results.push({
        ok: false,
        category_group_id: change.category_group_id,
        error: errorMessage(e),
      });
    }
  }
  return { results };
};

export const renderUpdateCategoryGroups = (
  out: UpdateCategoryGroupsResult,
): string => {
  const n = out.results.length;
  const okCount = out.results.filter((r) => r.ok).length;
  const errCount = n - okCount;
  const errs = errCount
    ? ` (${errCount} error${errCount === 1 ? "" : "s"})`
    : "";
  const header = `## Renamed ${okCount} / ${n} category group${n === 1 ? "" : "s"}${errs}`;
  const lines = out.results.map((r) =>
    r.ok
      ? `- [ok] "${r.before_name}" → "${r.after_name}" — id ${r.category_group_id}`
      : `- [error] ${r.category_group_id}: ${r.error}`,
  );
  return [header, ...lines].join("\n");
};

const DESCRIPTION =
  "Rename category groups. Find group ids with get_month and include_ids. Names are at most " +
  "50 characters. Refuses a name another group already has, and YNAB's own groups (Internal " +
  "Master Category, Credit Card Payments, Hidden Categories). A failed rename doesn't stop " +
  "the rest, and the response reports each one. To rename or move a category, use " +
  "update_categories. This tool can't create, hide, or delete a group: YNAB's API has no way " +
  "to hide or delete one, so the user does that in YNAB. Requires write access; a read-only " +
  "connection must be reconnected to use this tool.";

export const registerUpdateCategoryGroups = (
  server: McpServer,
  getClient: () => YnabClient,
  getProps: () => Props,
) => {
  server.registerTool(
    "update_category_groups",
    {
      title: "Update Category Groups",
      description: DESCRIPTION,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        plan_id: planIdParam,
        changes: z.array(GroupChangeSchema).min(1).max(50),
      },
    },
    async ({ plan_id, changes }) => {
      if (!getProps().canWrite) return scopeDeniedError();
      try {
        const out = await updateCategoryGroups(getClient(), plan_id, changes);
        return result(renderUpdateCategoryGroups(out), out);
      } catch (e) {
        return handleError(e);
      }
    },
  );
};
