import { expect, test } from "bun:test";
import { PageNodeSchema } from "@/kit/schema/types";
import { getAppPage } from "@/lib/apps";
import { owner } from "./support/testAuth";

test("Video History and Family Picks empty states have complete page nodes", async () => {
  const { row } = await owner();

  for (const pageId of ["history", "family-picks"]) {
    const page = getAppPage(row, "video", pageId);
    expect(page.ok).toBe(true);
    if (!page.ok) continue;

    expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
    const shelf = (page.value as { body: Array<Record<string, unknown>> }).body[0] as Record<string, unknown>;
    const emptyState = shelf.empty_state as Record<string, unknown>;
    expect(emptyState.icon).toBeString();
    expect(emptyState.text).toBeString();
    expect(emptyState.action_label).toBeString();
  }
});
