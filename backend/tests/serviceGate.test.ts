import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { serviceWalls } from "@/db/schema";
import { __resetServiceGateForTests, checkServiceWall, recordServiceWallOutcome } from "@/lib/serviceGate";
import { HostError } from "@maipai/spec/emulators/ts/host-emulator.js";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { createHost, __setPackageFetchForTests } from "@/lib/packageHost";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";
import { people } from "@/db/schema";

beforeEach(() => { resetDb(); __resetServiceGateForTests(); });

test("a 429 writes a spec-shaped persistent wall and refuses without probing", () => {
  recordServiceWallOutcome("example.com", 429);
  const row = db.select().from(serviceWalls).get();
  expect(row).toMatchObject({ serviceId: "example.com", exitId: "home", signal: "http_429" });
  expect(Date.parse(row!.until) - Date.parse(row!.since)).toBe(24 * 3_600_000);
  try { checkServiceWall("example.com"); throw new Error("not refused"); } catch (error) { expect((error as HostError).code).toBe("rate_limited"); }
});

test("only three server errors in a row wall a host; no status and a 404 count for nothing", () => {
  for (const status of [undefined, undefined, undefined, 404, 404, 404, 500, 500, 200, 500, 500]) recordServiceWallOutcome("example.com", status);
  expect(db.select().from(serviceWalls).all()).toEqual([]);
  recordServiceWallOutcome("example.com", 502);
  expect(db.select().from(serviceWalls).get()?.signal).toBe("three_failures_in_a_row");
});

test("a walled host is refused to every package without a request, and page words never wall one", async () => {
  await new TestClient().post("/api/auth/setup", { displayName: "atlas", secret: "correcthorse" });
  const actor = db.select().from(people).get()!;
  const pkg = (id: string) => createHost(actor, PackageManifest.parse({ id, version: "0.1.0", kind: "plugin", category: "Utilities", display: "Test", description: "A test package.", author: "MaiPai", license: "AGPL-3.0", platforms: ["home"], min_role: "child", incognito: "unaffected", consequential: false, offline: "full", min_app: "0.1.0", tier: 0, permissions: ["net:example.com"] }));
  let requests = 0;
  let status = 200;
  __setPackageFetchForTests(async () => { requests++; return new Response("Please sign in to pass the captcha", { status }); });
  try {
    __resetRateLimiterForTests();
    await pkg("first-pkg").fetch("https://example.com/a");
    expect(db.select().from(serviceWalls).all()).toEqual([]);
    status = 429;
    await expect(pkg("first-pkg").fetch("https://example.com/b")).rejects.toBeTruthy();
    const sent = requests;
    __resetRateLimiterForTests();
    await expect(pkg("second-pkg").fetch("https://example.com/c")).rejects.toMatchObject({ code: "rate_limited" });
    expect(requests).toBe(sent);
  } finally { __setPackageFetchForTests(null); }
});

test("one 403 walls a YouTube host and never another package host", () => {
  recordServiceWallOutcome("example.com", 403);
  expect(db.select().from(serviceWalls).all()).toEqual([]);
  expect(() => checkServiceWall("example.com")).not.toThrow();
  recordServiceWallOutcome("www.youtube.com", 403);
  expect(() => checkServiceWall("www.youtube.com")).toThrow("paused until");
});
