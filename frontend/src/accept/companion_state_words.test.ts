import { expect, test } from "bun:test";
import { workStateWords } from "@/shell/workStateWords";

const RAW = ["queued", "starting", "working", "needs_you", "attention", "waiting", "idle", "paused", "done", "failed", "archived", "cancelled", "stopped", "scheduled", "active", "fired", "watching", "confirming", "ready", "running", "making", "finished"];

test("every state reads as plain words", () => {
  for (const raw of RAW) {
    const words = workStateWords(raw);
    expect(words).not.toBe(raw);
    expect(words).not.toContain("_");
    expect(words[0]).toBe(words[0]!.toUpperCase());
  }
  expect(workStateWords("needs_you")).toBe("Needs you");
  expect(workStateWords("attention")).toBe("Needs you");
  expect(workStateWords("done")).toBe("Done");
  expect(workStateWords("something_new")).toBe("Something new");
});

test("the companion panel uses them", async () => {
  const source = await Bun.file(new URL("../shell/AmbientCompanionPane.tsx", import.meta.url)).text();
  expect(source).not.toContain("<p>{item.state}</p>");
  expect(source).not.toContain("<p>{row.state}</p>");
});
