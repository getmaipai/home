import { expect, test } from "bun:test";
import { getAppPage } from "@/lib/apps";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

test("served Image Browse page has the inline toolbar and Make a picture tile", async () => {
  resetDb();
  const { row } = await owner();
  const page = getAppPage(row, "image", "index");
  expect(page.ok).toBe(true);
  if (!page.ok) return;

  const shelf = (page.value as { body: Array<Record<string, any>> }).body[0]!;
  expect(shelf).toMatchObject({
    type: "media_shelf",
    title_position: "below",
    toolbar: "inline",
    batch: { select_label: "Select" },
    card_radius: "tight",
    trailing_action: {
      label: "Make a picture",
      icon: "plus",
      action: { navigate: { to: "/apps/image/create" } },
    },
  });
  expect(shelf.trailing_action_max).toBeUndefined();
  expect((page.value as { body: Array<Record<string, any>> }).body.every((node) => node.type !== "media_shelf" || node.title_position === "below")).toBe(true);
});
