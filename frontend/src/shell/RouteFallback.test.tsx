import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { i18n } from "@lingui/core";
import { RouteFallback, type RouteFallbackVariant } from "@/shell/RouteFallback";

afterEach(cleanup);

const variants: RouteFallbackVariant[] = ["list", "detail", "settings", "chat", "strip"];

describe("RouteFallback", () => {
  for (const variant of variants) {
    test(`${variant} is one busy, labelled status made of kit skeletons (CHAT-05)`, () => {
      const view = render(<RouteFallback variant={variant} />);
      const status = view.getByRole("status", { name: i18n._({ id: "Loading page", message: "Loading page" }) });
      expect(status.getAttribute("aria-busy")).toBe("true");
      expect(status.getAttribute("data-variant")).toBe(variant);
      expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
      expect(view.queryByRole("progressbar")).toBeNull();
    });
  }
  test("a custom label replaces the default name", () => {
    const view = render(<RouteFallback label="Loading notes" />);
    expect(view.getByRole("status", { name: "Loading notes" })).toBeTruthy();
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

describe("lazy fallbacks are never blank (CHAT-05)", () => {
  const files = sources(join(import.meta.dir, ".."));
  // The guided tour is a floating overlay, not a route or page slot: nothing to show while it loads, so `<Suspense fallback={null}><Tour` is allowed.
  const blank = /<Suspense\s+fallback=\{\s*(null|undefined|<>\s*<\/>|<div\s*\/>|<div>\s*<\/div>)\s*\}>(?!\s*<Tour\b)/;
  const bare = /<Suspense\s*>/;
  test("no Suspense in the app has a null, empty or missing fallback", () => {
    const offenders = files.filter((file) => { const text = readFileSync(file, "utf8"); return blank.test(text) || bare.test(text); });
    expect(offenders).toEqual([]);
  });
  test("every route Suspense in Routes.tsx uses RouteFallback", () => {
    const text = readFileSync(join(import.meta.dir, "Routes.tsx"), "utf8");
    const all = text.match(/<Suspense fallback=\{[^}]*\}>(?!\s*<Tour\b)/g) ?? [];
    expect(all.length).toBeGreaterThan(10);
    expect(all.filter((entry) => !entry.includes("<RouteFallback"))).toEqual([]);
  });
});
