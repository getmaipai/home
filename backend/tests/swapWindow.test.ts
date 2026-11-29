import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("Swap character lets the person choose where in the clip the swap starts and for how long, and sends both", () => {
  const page = JSON.parse(readFileSync(new URL("../packages/video/pages/swap.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  const bar = page.body.find((node) => node.type === "prompt_bar")!;
  const states = (bar.chips ?? []).map((chip: { state: string }) => chip.state);
  expect(states).toEqual(["from_s", "seconds"]);
  for (const chip of bar.chips) {
    expect(chip.icon_only).toBe(true);
    expect(chip.options.length).toBeGreaterThan(1);
    expect(JSON.stringify(chip)).not.toMatch(/\b(model|GB|RAM|memory|credits|pack)\b/i);
  }
  expect(bar.submit.call.args).toMatchObject({ from_s: "{from_s}", seconds: "{seconds}" });
});
