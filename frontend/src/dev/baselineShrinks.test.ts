import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { baselineGrowth, withoutNewKitFiles, type BaselineValue } from "./baselineShrinks";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FRONTEND_DEV = fileURLToPath(new URL("./", import.meta.url));

function mergeBase(): string {
  try {
    return execFileSync("git", ["merge-base", "HEAD", "origin/main"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "HEAD";
  } catch {
    return "HEAD";
  }
}

function atBase(revision: string, path: string): BaselineValue | null {
  try {
    return JSON.parse(execFileSync("git", ["show", `${revision}:${path}`], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) as BaselineValue;
  } catch {
    return null;
  }
}

describe("lint baselines only shrink", () => {
  test("reports added keys, raised counts, and longer arrays", () => {
    expect(baselineGrowth({ a: 1 }, { a: 1, b: 1 })).toEqual(["b"]);
    expect(baselineGrowth({ a: 1 }, { a: 2 })).toEqual(["a"]);
    expect(baselineGrowth(["known"], ["known", "new"])).toEqual(['["new"]']);
  });

  test("detects an added entry in each allowance file shape", () => {
    const allowanceFiles = ["frontend/src/dev/color-lint-allowlist.json", "frontend/src/dev/i18n-allowlist.json", "frontend/src/dev/elements-adoption.json"];
    for (const relative of allowanceFiles) {
      const prior = atBase(mergeBase(), relative);
      if (prior === null) continue;
      const added: BaselineValue =
        Array.isArray(prior)
          ? [...prior, "new allowance"]
          : typeof prior === "object" && prior !== null
            ? { ...prior, addedAllowance: 1 }
            : [prior, "new allowance"];
      expect(baselineGrowth(prior, added), relative).not.toEqual([]);
    }
  });

  test("allows removed keys, lowered counts, and unchanged values", () => {
    expect(baselineGrowth({ a: 2, b: 1 }, { a: 1 })).toEqual([]);
    expect(baselineGrowth(["known", "removed"], ["known"])).toEqual([]);
    expect(baselineGrowth({ nested: { count: 3 } }, { nested: { count: 3 } })).toEqual([]);
  });

  test("a kit pin's new files are not growth, but a changed entry still is", () => {
    const before = { kitTag: "ui-v1", items: [{ file: "a.tsx", verdict: "wire-now" }] };
    const added = { kitTag: "ui-v2", items: [{ file: "a.tsx", verdict: "wire-now" }, { file: "b.tsx", verdict: "later" }] };
    expect(baselineGrowth(before, withoutNewKitFiles(before, added))).toEqual([]);
    const changed = { kitTag: "ui-v2", items: [{ file: "a.tsx", verdict: "later" }] };
    expect(baselineGrowth(before, withoutNewKitFiles(before, changed))).not.toEqual([]);
    const samePin = { ...added, kitTag: "ui-v1" };
    expect(baselineGrowth(before, withoutNewKitFiles(before, samePin))).not.toEqual([]);
  });

  test("all current lint baselines are clean against the origin/main merge-base", () => {
    const base = mergeBase();
    const files = [
      ...readdirSync(FRONTEND_DEV)
        .filter((name) => name.endsWith("baseline.json") || name.endsWith("allowlist.json") || name === "elements-adoption.json")
        .map((name) => `frontend/src/dev/${name}`),
      "backend/rules-baseline.json",
    ];
    const missing = files.filter((relative) => !existsSync(`${ROOT}/${relative}`));
    expect(missing, "listed lint baselines must exist in the worktree").toEqual([]);
    const growth = files.flatMap((relative) => {
      const prior = atBase(base, relative);
      if (prior === null) return [];
      const current = JSON.parse(readFileSync(`${ROOT}/${relative}`, "utf8")) as BaselineValue;
      return baselineGrowth(prior, withoutNewKitFiles(prior, current)).map((path) => `${relative}:${path}`);
    });
    expect(growth, "lint baselines and allowlists may only shrink").toEqual([]);
  });
});
