import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { notifyBaselineProblems, notifyFindings, type NotifyBaseline } from "./notifyLints";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const baseline = JSON.parse(readFileSync(fileURLToPath(new URL("./notify-lint-baseline.json", import.meta.url)), "utf8")) as NotifyBaseline;

describe("one toast style lint (CHAT-13)", () => {
  test("a direct sonner toast call fails, in every form", () => {
    const found = notifyFindings(SRC, {
      "bad.tsx": `import { toast } from "sonner"; toast.error("x"); toast.success("y"); toast("z"); toast.message("m"); toast.warning("w");`,
    });
    expect(found).toEqual([{ file: "bad.tsx", count: 5 }]);
    expect(notifyBaselineProblems(found, {})).toEqual(["bad.tsx: new direct toast call(s) (5); use notify from lib/notify instead"]);
  });

  test("the notify helper passes, and so do words that only look like toast", () => {
    const found = notifyFindings(SRC, {
      "good.tsx": `import { notify } from "@/lib/notify"; notify.problem("x"); notify.success("y"); notify.info("z"); const t = useToast(); t.push("q"); const kit = useToast(); kit.push("kit"); const mytoast = 1; // toast.error( in a comment`,
    });
    expect(found).toEqual([]);
  });

  test("the helper itself is the one place that may call sonner", () => {
    expect(notifyFindings(SRC, { "lib/notify.ts": `toast.error("x")` })).toEqual([]);
  });

  test("growth, new files and stale entries are reported", () => {
    const found = notifyFindings(SRC, { "a.tsx": `toast("x"); toast("y");` });
    expect(notifyBaselineProblems(found, { "a.tsx": 1, "b.tsx": 2 })).toEqual([
      "a.tsx: grew from 1 to 2; use notify from lib/notify instead",
      "b.tsx: baseline is stale (2, measured 0); lower the baseline number",
    ]);
  });

  test("the real source tree matches the shrink-only baseline", () => {
    const problems = notifyBaselineProblems(notifyFindings(SRC), baseline);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
