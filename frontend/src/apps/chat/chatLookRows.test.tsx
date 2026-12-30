import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileDiffNode } from "@/apps/code/codeThreadParts";
import { render } from "@testing-library/react";

describe("the chat look's rows", () => {
  test("an unbound tool draws as the kit's row", () => {
    expect(readFileSync(new URL("./ChatThread.tsx", import.meta.url), "utf8")).toContain('<AdminToolFallback {...props} variant="row" />');
  });

  test("a change's diff folds long lines", () => {
    const { container } = render(<>{fileDiffNode("a.ts", "@@ -1 +1 @@\n+const a = 1")}</>);
    expect(container.querySelector('[data-slot="inline-diff-line"]:last-child')?.className).toContain("whitespace-pre-wrap");
  });
});
