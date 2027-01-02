import { describe, expect, test } from "bun:test";
import { createRoutePreloader } from "@/lib/routePreload";

describe("route preload", () => {
  test("runs a route loader once", async () => {
    let calls = 0;
    const preloadRoute = createRoutePreloader({ "/example": async () => { calls += 1; } });

    preloadRoute("/example");
    preloadRoute("/example");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toBe(1);
  });

  test("swallows a rejected preload and lets a later call retry", async () => {
    let calls = 0;
    const preloadRoute = createRoutePreloader({
      "/example": async () => {
        calls += 1;
        if (calls === 1) throw new Error("chunk unavailable");
      },
    });

    preloadRoute("/example");
    await new Promise((resolve) => setTimeout(resolve, 0));
    preloadRoute("/example");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toBe(2);
  });

  test("ignores an unknown path", async () => {
    let calls = 0;
    const preloadRoute = createRoutePreloader({ "/known": async () => { calls += 1; } });

    preloadRoute("/unknown");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toBe(0);
  });
  test("retries a failed preload of a route with a parameter", async () => {
    let calls = 0;
    const preloadRoute = createRoutePreloader({
      "/people/:id": async () => {
        calls += 1;
        if (calls === 1) throw new Error("chunk unavailable");
      },
    });

    preloadRoute("/people/abc");
    await new Promise((resolve) => setTimeout(resolve, 0));
    preloadRoute("/people/xyz");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toBe(2);
  });
});

// A phone has no hover, so a first tap on Chat or Library used to wait for that page's code to download.
test("the main menu's pages are fetched once the shell is idle, and not after leaving", async () => {
  const { preloadWhenIdle } = await import("@/lib/routePreload");
  const asked: string[] = [];
  let run: (() => void) | null = null;
  const stop = preloadWhenIdle(["/chat", "/files"], (path) => asked.push(path), (callback) => { run = callback; return () => { run = null; }; });
  expect(asked).toEqual([]);
  run!();
  expect(asked).toEqual(["/chat", "/files"]);
  const later: string[] = [];
  let runLater: (() => void) | null = null;
  const stopLater = preloadWhenIdle(["/media"], (path) => later.push(path), (callback) => { runLater = callback; return () => {}; });
  stopLater();
  runLater!();
  expect(later).toEqual([]);
  stop();
});
