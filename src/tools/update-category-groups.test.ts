import { describe, test, expect, vi } from "bun:test";
import { YnabError, type YnabClient } from "../ynab";
import { groups } from "./categories.fixture";
import {
  UpdateCategoryGroupsResultSchema,
  groupChangeRefusal,
  renderUpdateCategoryGroups,
  updateCategoryGroups,
} from "./update-category-groups";

describe("groupChangeRefusal", () => {
  test("refuses what YNAB would reject or what would confuse later", () => {
    const refuse = (category_group_id: string, name: string) => {
      const out = groupChangeRefusal({ category_group_id, name }, groups());
      return "refusal" in out ? out.refusal : null;
    };
    expect(refuse("nope", "x")).toMatch(/No such category group/);
    expect(refuse("dead", "x")).toMatch(/No such category group/);
    expect(refuse("cc", "Cards")).toMatch(/managed by YNAB/);
    expect(refuse("int", "x")).toMatch(/managed by YNAB/);
    expect(refuse("fun", "Fun")).toMatch(/Nothing/);
    expect(refuse("fun", "monthly  subscriptions")).toMatch(
      /"Monthly Subscriptions" \(id subs\)/,
    );
    expect(refuse("fun", "dead")).toBeNull();
    expect(refuse("fun", "fun")).toBeNull();
  });
});

describe("updateCategoryGroups", () => {
  test("PATCHes each valid rename, reports before/after, and keeps going after a failure", async () => {
    const updateCategoryGroup = vi.fn(
      async (_p: string, id: string, body: { name: string }) => {
        if (id === "subs") throw new YnabError(400, "bad");
        const g = groups().find((g) => g.id === id);
        if (!g) throw new Error(id);
        return { data: { category_group: { ...g, ...body } } };
      },
    );
    const client = {
      listCategories: async () => ({ data: { category_groups: groups() } }),
      updateCategoryGroup,
    } as unknown as YnabClient;
    const out = await updateCategoryGroups(client, "plan", [
      { category_group_id: "fun", name: "Play" },
      { category_group_id: "subs", name: "Subscriptions" },
      { category_group_id: "subs", name: "play" },
    ]);
    UpdateCategoryGroupsResultSchema.parse(out);
    expect(updateCategoryGroup.mock.calls).toEqual([
      ["plan", "fun", { name: "Play" }],
      ["plan", "subs", { name: "Subscriptions" }],
    ]);
    expect(out.results).toMatchObject([
      { ok: true, before_name: "Fun", after_name: "Play" },
      { ok: false, error: "YNAB 400: bad" },
      { ok: false, error: expect.stringMatching(/"Play" \(id fun\)/) },
    ]);
    expect(renderUpdateCategoryGroups(out)).toContain(
      '## Renamed 1 / 3 category groups (2 errors)\n- [ok] "Fun" → "Play" — id fun',
    );
  });
});
