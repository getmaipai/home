import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("a person's own station card offers edit and copy", () => {
  const page = JSON.parse(readFileSync(join(import.meta.dir, "../../../packages/audio/pages/youtube-stations.json"), "utf8")) as { body: Array<{ heading?: string; row_actions?: Array<{ label: string; action: Record<string, unknown> }> }> };
  const actions = page.body.find((node) => node.heading === "Your stations")!.row_actions!;
  expect(actions.find((action) => action.label === "Edit station")?.action).toEqual({ navigate: { to: "/apps/audio/youtube-station", state: { id: "{id}" } } });
  expect(actions.find((action) => action.label === "Copy station")?.action).toMatchObject({ call: { args: { action: "copy", id: "{id}" } } });
});
