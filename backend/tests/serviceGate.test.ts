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
  recordServiceWallOutcome("www.youtube.com", 429);
  const row = db.select().from(serviceWalls).get();
  expect(row).toMatchObject({ serviceId: "www.youtube.com", exitId: "home", signal: "http_429" });
  expect(Date.parse(row!.until) - Date.parse(row!.since)).toBe(24 * 3_600_000);
  try { checkServiceWall("www.youtube.com"); throw new Error("not refused"); } catch (error) { expect((error as HostError).code).toBe("rate_limited"); }
});

test("only three server errors in a row wall a host; no status and a 404 count for nothing", () => {
  for (const status of [undefined, undefined, undefined, 404, 404, 404, 500, 500, 200, 500, 500]) recordServiceWallOutcome("www.youtube.com", status);
  expect(db.select().from(serviceWalls).all()).toEqual([]);
  recordServiceWallOutcome("www.youtube.com", 502);
  expect(db.select().from(serviceWalls).get()?.signal).toBe("three_failures_in_a_row");
});

test("a walled host is refused to every package without a request, and another host's refusal never walls", async () => {
  await new TestClient().post("/api/auth/setup", { displayName: "atlas", secret: "correcthorse" });
  const actor = db.select().from(people).get()!;
  const pkg = (id: string) => createHost(actor, PackageManifest.parse({ id, version: "0.1.0", kind: "plugin", category: "Utilities", display: "Test", description: "A test package.", author: "MaiPai", license: "AGPL-3.0", platforms: ["home"], min_role: "child", incognito: "unaffected", consequential: false, offline: "full", min_app: "0.1.0", tier: 0, permissions: ["net:example.com", "net:www.youtube.com"] }));
  let status = 403;
  const sent: string[] = [];
  // The only way to the walled host here is a fixture redirect, so nothing in this test can call it.
  __setPackageFetchForTests(async (url) => {
    sent.push(new URL(String(url)).host);
    return status === 302 ? new Response(null, { status, headers: { location: "https://www.youtube.com/fixture" } }) : new Response("Please sign in to pass the captcha", { status });
  });
  try {
    __resetRateLimiterForTests();
    await expect(pkg("first-pkg").fetch("https://example.com/a")).rejects.toBeTruthy();
    expect(db.select().from(serviceWalls).all()).toEqual([]);
    recordServiceWallOutcome("www.youtube.com", 429);
    status = 302;
    await expect(pkg("second-pkg").fetch("https://example.com/b")).rejects.toMatchObject({ code: "rate_limited" });
    __resetRateLimiterForTests();
    await expect(pkg("third-pkg").fetch("https://example.com/c")).rejects.toMatchObject({ code: "rate_limited" });
    expect(sent).toEqual(["example.com", "example.com", "example.com"]);
  } finally { __setPackageFetchForTests(null); }
});
