import { invalidateManifestStats } from "@/lib/manifestStat";
import { describe, expect, test, beforeEach, afterEach, spyOn } from "bun:test";
import { readFileSync, readdirSync, mkdirSync, writeFileSync, utimesSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { getHouseholdSettingValue, setHouseholdSettingValue, __resetSettingsCacheForTests } from "@/lib/settings";
import {
  listPackageIds,
  loadPackage,
  loadManifestOnly,
  loadProjectPackage,
  registerAllPackageNotificationTypes,
  registerAllPackageProjectTypes,
  warmPackage,
  __resetWarmStateForTests,
  __resetPackageCachesForTests,
  runPlugin,
} from "@/lib/plugins";
import { __setSeededOutcomesForBench } from "@/lib/benchSampling";
import { people } from "@/db/schema";
import { getProjectType, __resetProjectTypesForTests } from "@/lib/projects/projectTypes";
import { installedPackageVersionDir, PACKAGES_DIR } from "@/lib/paths";
import { db } from "@/db";
import { recall } from "@/lib/memory";
import { scheduledJobs, packageInstalls } from "@/db/schema";
import { eq } from "drizzle-orm";
import { __drainBackgroundWorkForTests } from "@/lib/backgroundWork";
import { __clearPackageCacheDirForTests } from "@/lib/packageCache";
import { useDefaultScriptedStack } from "./stackFixture";
import { HOME_USER_AGENT } from "@/lib/outbound";

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetWarmStateForTests();
  useDefaultScriptedStack();
});

describe("the bundled remember package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("remember");
    const loaded = loadPackage("remember");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("remember");
    expect(loaded.value.manifest.permissions).toContain("memory:write");
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

describe("the bundled scene package", () => {
  test("is discoverable and its manifest and recipe validate", () => {
    expect(listPackageIds()).toContain("scene");
    const loaded = loadPackage("scene");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.offer).toMatchObject({ mode: "conditional", gate: "sceneAllowed" });
    expect(loaded.value.recipe.steps[0]?.op).toBe("format");
  });
});

describe("the bundled recall package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("recall");
    const loaded = loadPackage("recall");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("recall");
    expect(loaded.value.manifest.permissions).toContain("memory:read");
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

// The first real plugin built on host.fetch (2026-09-05). No automated
// test here calls the real Open-Meteo API (bun:test stays deterministic
// and offline per .github/CLAUDE.md's testing standards); the recipe's
// own step logic - geocode, pick coordinates, forecast, pick temperature,
// format - has its own dedicated conformance fixture
// (spec/fixtures/recipes/weather-geocoded.json) using response shapes
// captured from a real Open-Meteo call, and the real host.fetch mechanics
// (permission/rate-limit/SSRF gating, the actual HTTP call) are covered
// in packageHost.test.ts. This just proves the package itself is real
// and well-formed.
describe("the bundled weather package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("weather");
    const loaded = loadPackage("weather");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("weather");
    expect(loaded.value.manifest.permissions).toEqual(
      expect.arrayContaining(["net:geocoding-api.open-meteo.com", "net:api.open-meteo.com"]),
    );
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

// KS-02B: the `define` and `knowledge` packages are retired (a word or fact
// question is now `websearch` with a scope, answered from tier K). Their
// bundled directories must stay gone so a refresh or a stray merge cannot
// quietly bring a second lookup path back.
describe("the retired define and knowledge packages", () => {
  test("are no longer bundled", () => {
    expect(listPackageIds()).not.toContain("define");
    expect(listPackageIds()).not.toContain("knowledge");
  });
});

// The third real plugin built on host.fetch (2026-09-05), and the first
// with zero inputs - no wildcard capture, `deterministicArgs()`'s
// no-required-args path fires it with `{}`. Same posture as the other
// two: no automated test calls the real icanhazdadjoke.com; the recipe's
// own step logic has its own conformance fixture
// (spec/fixtures/recipes/joke.json). Live-verified through both
// runPlugin directly and the full turn engine's real deterministic
// routing.
describe("the bundled joke package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("joke");
    const loaded = loadPackage("joke");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("joke");
    expect(loaded.value.manifest.permissions).toContain("net:icanhazdadjoke.com");
    expect(loaded.value.recipe.inputs).toEqual([]);
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

// The fourth real plugin built on host.fetch (2026-09-05). Same posture as
// the others: no automated test here calls the real opentdb.com; the
// recipe's own step logic has its own conformance fixture
// (spec/fixtures/recipes/trivia.json), using a real captured response that
// includes opentdb.com's own unconditional HTML-entity encoding - the fixture
// that drove interpolate()'s entity-decoding fix (recipe-interpreter.ts,
// recipe_interpreter.py) landing the same day.
describe("the bundled trivia package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("trivia");
    const loaded = loadPackage("trivia");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("trivia");
    expect(loaded.value.manifest.permissions).toContain("net:opentdb.com");
    expect(loaded.value.recipe.inputs).toEqual([]);
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

// The first package to hand a household member's own free-typed text
// straight to the `compute` step (step 7) rather than a package's own
// hardcoded template - unlike weather/joke/trivia above, no
// network call to avoid, so this one runs for real, deterministically
// and offline, in every test run rather than only being conformance-
// fixture-covered.
describe("the bundled math package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("math");
    const loaded = loadPackage("math");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("math");
    expect(loaded.value.manifest.permissions).toEqual([]);
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

describe("the bundled convert package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("convert");
    const loaded = loadPackage("convert");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("convert");
    expect(loaded.value.manifest.permissions).toEqual([]);
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

describe("the bundled translate package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("translate");
    const loaded = loadPackage("translate");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("translate");
    expect(loaded.value.manifest.permissions).toEqual(["llm:complete"]);
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

describe("the bundled websearch package", () => {
  test("is discoverable and its manifest + recipe validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("websearch");
    const loaded = loadPackage("websearch");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.id).toBe("websearch");
    expect(loaded.value.manifest.permissions).toEqual(["integration:searxng", "llm:complete"]);
    expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
  });
});

describe("the bundled step-8 packages (lists, reminders, timers)", () => {
  const cases: [string, string[]][] = [
    ["remind", ["reminders:write", "lists:write", "lists:read"]],
    ["timer", ["timers:write", "reminders:write"]],
  ];
  for (const [id, permissions] of cases) {
    test(`${id} is discoverable and its manifest + recipe validate against spec's schemas`, () => {
      expect(listPackageIds()).toContain(id);
      const loaded = loadPackage(id);
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.value.manifest.id).toBe(id);
      expect(loaded.value.manifest.permissions).toEqual(permissions);
      expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
    });
  }
});

describe("the bundled step-9 packages (lights, lock)", () => {
  const cases: [string, string[]][] = [
    ["lights-on", ["home:light"]],
    ["lights-off", ["home:light"]],
    ["lock-doors", ["home:lock"]],
  ];
  for (const [id, permissions] of cases) {
    test(`${id} is discoverable and its manifest + recipe validate against spec's schemas`, () => {
      expect(listPackageIds()).toContain(id);
      const loaded = loadPackage(id);
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.value.manifest.id).toBe(id);
      expect(loaded.value.manifest.permissions).toEqual(permissions);
      expect(loaded.value.recipe.steps.length).toBeGreaterThan(0);
    });
  }

  test("lock-doors declares consequential: true and no routing.patterns", () => {
    const loaded = loadPackage("lock-doors");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.manifest.consequential).toBe(true);
    expect(loaded.value.manifest.routing?.patterns ?? []).toEqual([]);
  });
});

describe("SEC-2: PACKAGES_DIR readers reject a malformed/traversal id before any join()", () => {
  test("loadManifestOnly rejects it", () => {
    const result = loadManifestOnly("../../data/packages/weather");
    expect(result.ok).toBe(false);
  });

  test("loadPackage rejects it", () => {
    const result = loadPackage("../../data/packages/weather");
    expect(result.ok).toBe(false);
  });
});

async function owner() {
  const client = new TestClient();
  const response = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(response.status).toBe(201);
  const me = await client.get("/api/auth/me");
  expect(me.status).toBe(200);
  return client;
}

async function child(owner: TestClient) {
  const created = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
  const person = (await created.json()) as { id: string };
  const client = new TestClient();
  await client.post("/api/auth/select", { personId: person.id });
  return client;
}

async function teen(owner: TestClient) {
  const created = await owner.post("/api/people", { displayName: "Nova", role: "teen" });
  const person = (await created.json()) as { id: string };
  const client = new TestClient();
  await client.post("/api/auth/select", { personId: person.id });
  return client;
}

describe("GET /api/plugins", () => {
  test("requires auth", async () => {
    const res = await new TestClient().get("/api/plugins");
    expect(res.status).toBe(401);
  });

  test("lists the bundled remember package's manifest", async () => {
    const client = await owner();
    const res = await client.get("/api/plugins");
    const body = (await res.json()) as Array<{ id: string }>;
    expect(body.some((m) => m.id === "remember")).toBe(true);
  });

  test("filters packages by the signed-in person's minimum role", async () => {
    const ownerClient = await owner();
    const ownerResponse = await ownerClient.get("/api/plugins");
    const ownerPackages = (await ownerResponse.json()) as Array<{ id: string }>;
    const allIds = ownerPackages.map((manifest) => manifest.id).sort();
    expect(allIds).toContain("lock-doors");

    const childClient = await child(ownerClient);
    const childResponse = await childClient.get("/api/plugins");
    const childPackages = (await childResponse.json()) as Array<{ id: string }>;
    expect(childPackages.map((manifest) => manifest.id).sort()).toEqual(allIds.filter((id) => !["lock-doors", "feeds-household", "book-lookup", "place-lookup", "make_sound", "make_band", "make_album", "make_song_style", "edit_band", "edit_album", "edit_song_style", "edit_video", "make_film", "make_reference_video", "format-email", "uptime", "mail", "money", "calendar", "code", "identify_thing", "investigate_screen", "look_camera", "who_is_that", "mealie", "paperless"].includes(id)));

    const teenClient = await teen(ownerClient);
    const teenResponse = await teenClient.get("/api/plugins");
    const teenPackages = (await teenResponse.json()) as Array<{ id: string }>;
    // Owner ruling 2026-10-17: teens make pictures and videos, so the teen lists generate_image and generate_video (a child does not, above).
    // CONTENT-POLICY-04: a teen and a child list generate_music and edit_music (the song lane); sounds, bands, albums and styles stay adult only.
    expect(teenPackages.map((manifest) => manifest.id).sort()).toEqual(allIds.filter((id) => id !== "make_sound" && id !== "make_band" && !["make_album", "make_song_style", "edit_band", "edit_album", "edit_song_style"].includes(id) && id !== "edit_video" && id !== "make_film" && id !== "make_reference_video" && id !== "uptime" && id !== "mail" && id !== "money" && id !== "calendar" && id !== "code" && !["identify_thing", "investigate_screen", "look_camera", "who_is_that", "mealie", "paperless"].includes(id)));
    expect(teenPackages.map((manifest) => manifest.id)).toContain("lock-doors");
  });
});

describe("POST /api/plugins/remember/run", () => {
  test("runs the recipe end to end: replies, and the fact lands in the real memory store", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/remember/run", { fact: "the wifi password is on the fridge" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toBe("Got it, I'll remember that.");

    const matches = recall(db.select().from(people).where(eq(people.displayName, "Sage")).get()!, "wifi password");
    expect(matches.some((m) => m.record.text.includes("wifi password"))).toBe(true);
  });

  test("a child, exactly at the min_role floor, can still run it", async () => {
    const ownerClient = await owner();
    const childClient = await child(ownerClient);
    const res = await childClient.post("/api/plugins/remember/run", { fact: "loses the second remote" });
    expect(res.status).toBe(200);
  });

  test("404s for an unknown package id", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/does-not-exist/run", { fact: "x" });
    expect(res.status).toBe(404);
  });

  // SEC-2 (code review, 2026-09-06): Hono matches `/:id/run` on the raw,
  // un-decoded path and only percent-decodes the param afterward, so a
  // `%2F`-encoded id used to reach `join(PACKAGES_DIR, id, ...)` as a
  // real `../../` traversal. app.request() (what TestClient wraps) does
  // the identical raw-path routing a real HTTP request would.
  test("a path-traversal id is rejected without ever touching the filesystem, not treated as a 404", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/..%2F..%2Fdata%2Fpackages%2Fweather/run", { fact: "x" });
    expect(res.status).toBe(400);
  });


  // A review (2026-09-04) found that a missing required input reached
  // the interpreter, left its `{fact}` placeholder un-interpolated, and
  // was written to the real memory store as literal text with a 200
  // back. This is the regression test for that fix.
  test("400s and writes nothing when a required input is missing", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/remember/run", {});
    expect(res.status).toBe(400);

    const matches = recall(db.select().from(people).where(eq(people.displayName, "Sage")).get()!, "fact");
    expect(matches.some((m) => m.record.text.includes("{fact}"))).toBe(false);
  });
});

describe("POST /api/plugins/recall/run", () => {
  test("runs the recipe end to end: finds and speaks back a real remembered fact", async () => {
    const client = await owner();
    const remembered = await client.post("/api/plugins/remember/run", { fact: "the wifi password is on the fridge" });
    expect(remembered.status).toBe(200);
    await __drainBackgroundWorkForTests();

    const res = await client.post("/api/plugins/recall/run", { topic: "wifi password" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toContain("wifi password");
  });

  test("a plain, honest reply when nothing matches - not an empty string or an error", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/recall/run", { topic: "the moon landing" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toBe("I don't remember anything about that.");
  });

  test("a child, exactly at the min_role floor, can still run it", async () => {
    const ownerClient = await owner();
    const childClient = await child(ownerClient);
    const res = await childClient.post("/api/plugins/recall/run", { topic: "anything" });
    expect(res.status).toBe(200);
  });

  test("400s for a missing required input", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/recall/run", {});
    expect(res.status).toBe(400);
  });
});

describe("POST /api/plugins/math/run", () => {
  test("runs the recipe end to end: a real compute step evaluation", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/math/run", { expression: "15 * 12" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toBe("180");
  });

  // Names what this actually exercises: sqrt(), not unit conversion -
  // real unit-conversion coverage (compute's "X unit to unit" syntax)
  // lives in the convert package's own tests below, since that's the
  // package scoped to that syntax.
  test("supports sqrt(), via compute's own restricted evaluator", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/math/run", { expression: "sqrt(144)" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toBe("12");
  });

  // A real gap found while building this package: a malformed expression
  // (compute's own restricted evaluator can't parse "plus" as an
  // operator) used to propagate as an unhandled error all the way past
  // this route - runPlugin() had no case for ComputeError, only
  // HostError, so it fell through to `throw err` and Hono's own
  // catch-all returned a bare 500 instead of a clean, specific 400. This
  // is the regression test for that fix (lib/plugins.ts, spec's own
  // recipe-interpreter.ts on both TS and Python). The exact message is
  // asserted (not just a substring that's always present because the
  // input round-trips into it) so a regression in evaluateExpression's
  // own message-generation logic - not just its ComputeError-ness -
  // would fail this test too.
  // #72's normalizeSpokenMath() (b9ffc9c) now turns "plus"/"minus"/
  // "times"/etc into real operators before evaluation, so "15 plus 12"
  // itself no longer reaches the evaluator malformed - it evaluates to
  // 27. "fifteen plus twelve" still does, since normalizeSpokenMath()
  // only rewrites operator WORDS, not spelled-out number words, and the
  // error message reports the normalized text (what the evaluator
  // actually saw), not the original input.
  test("400s with a clear message for a malformed expression, not a 500", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/math/run", { expression: "fifteen plus twelve" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('"fifteen + twelve" failed to evaluate: Undefined symbol fifteen');
  });
});

describe("POST /api/plugins/convert/run", () => {
  test("runs the recipe end to end: compute's own unit-conversion syntax", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/convert/run", { expression: "5 miles to km" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toBe("8.04672 km");
  });

  // mathjs has no currency units - this is the honest boundary
  // documented in the package's own README, not a bug: currency needs a
  // separate package with a real exchange-rate lookup.
  test("400s for currency, which isn't a unit mathjs knows", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/convert/run", { expression: "5 dollars to euros" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('"5 dollars to euros" failed to evaluate: Undefined symbol dollars');
  });
});

describe("POST /api/plugins/translate/run", () => {
  // No real chat model in tests - lib/llm.ts's own default (no engine
  // configured) resolves to a deterministic stub client (the same one
  // backend/tests/llm.test.ts and packageHost.test.ts use), so this
  // proves the real recipe -> llm_complete -> host.llm.complete ->
  // lib/llm.ts wiring end to end without needing a real model loaded,
  // not real translation quality (that's the model's own job).
  test("runs the recipe end to end: llm_complete through the real host, stub chat backend", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/translate/run", { expression: "hello world to spanish" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toContain("hello world to spanish");
    expect(body.reply?.text).toContain("[stub model: no real model loaded, this is a canned reply]");
  });
});

describe("POST /api/plugins/websearch/run", () => {
  // A real local SearXNG stand-in (Bun.serve) plus the stub chat backend
  // (no real engine configured in tests) - proves the real recipe chain
  // end to end: integration.call("searxng", "search", ...) -> the real
  // rows binding -> pick -> format with a synthesis_hint and no text
  // (CHAT-16: the composer phrases the rows in the turn; run directly,
  // the package returns the rows, the hint and no reply). Not real
  // search or answer quality (that needs a real SearXNG instance and a
  // real model, see this package's own quality_scale.yaml).
  test("runs the recipe end to end: integration.call through to the rows and the synthesis_hint, no reply", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: () =>
        Response.json({
          results: [{ title: "Mount Everest", url: "https://example.com/everest", content: "The tallest mountain above sea level." }],
        }),
    });
    try {
      setHouseholdSettingValue("search.searxng_url", `http://127.0.0.1:${server.port}`);
      const client = await owner();
      const res = await client.post("/api/plugins/websearch/run", { expression: "the tallest mountain" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reply?: { text: string }; data?: { rows?: { title: string; url: string }[]; query?: string }; synthesis_hint?: string };
      expect(body.reply).toBeUndefined();
      expect(body.synthesis_hint).toContain("answer the question from these search results");
      expect(body.data?.rows?.map((r) => r.title)).toEqual(["Mount Everest"]);
      expect(body.data?.query).toBe("the tallest mountain");
    } finally {
      server.stop(true);
    }
  });

  test("400s with a clear message when SearXNG isn't set up yet", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/websearch/run", { expression: "the tallest mountain" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain("isn't set up yet");
  });
});

describe("POST /api/plugins/remind/run", () => {
  test("runs the recipe end to end: real chrono-node parsing, a real scheduled core job", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/remind/run", { expression: "at 6 to call Nadia" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toContain("call Nadia");
    const rows = db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "reminders.fire")).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("core");
  });

  test("400s with a clear message when no time phrase is found", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/remind/run", { expression: "call Nadia" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain("figure out when");
  });
});

describe("POST /api/plugins/timer/run", () => {
  test("runs the recipe end to end: exact deterministic duration parsing, a real scheduled core job", async () => {
    const client = await owner();
    const before = Date.now();
    const res = await client.post("/api/plugins/timer/run", { expression: "ten minutes" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply?: { text: string } };
    expect(body.reply?.text).toContain("ten minutes");
    const rows = db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "timers.fire")).all();
    expect(rows).toHaveLength(1);
    const nextRunAt = new Date(rows[0]!.nextRunAt).getTime();
    expect(nextRunAt).toBeGreaterThanOrEqual(before + 600_000);
    expect(nextRunAt).toBeLessThan(before + 601_000);
  });

  test("400s with a clear message for a duration this grammar doesn't cover", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/timer/run", { expression: "a while" });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/plugins/lights-on and lights-off/run", () => {
  test("runs the recipe end to end: a real POST to Home Assistant's own REST shape", async () => {
    let seenPath = "";
    let seenBody: unknown = null;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: async (req) => {
        seenPath = new URL(req.url).pathname;
        seenBody = await req.json();
        return Response.json({ context: { id: "abc" } });
      },
    });
    try {
      setHouseholdSettingValue("home.base_url", `http://127.0.0.1:${server.port}`);
      setHouseholdSettingValue("home.access_token", "test-token");
      const client = await owner();
      const res = await client.post("/api/plugins/lights-on/run", { room: "living room" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reply?: { text: string } };
      expect(body.reply?.text).toBe("Turning on the living room light.");
      expect(seenPath).toBe("/api/services/light/turn_on");
      expect(seenBody).toEqual({ area: "living room" });
    } finally {
      server.stop(true);
    }
  });

  test("400s with a clear message when Home Assistant isn't set up yet", async () => {
    const client = await owner();
    const res = await client.post("/api/plugins/lights-off/run", { room: "kitchen" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain("isn't set up yet");
  });
});

describe("POST /api/plugins/lock-doors/run", () => {
  test("runs the recipe end to end: a real POST to Home Assistant's own lock.lock service", async () => {
    let seenPath = "";
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: async (req) => {
        seenPath = new URL(req.url).pathname;
        return Response.json({ context: { id: "abc" } });
      },
    });
    try {
      setHouseholdSettingValue("home.base_url", `http://127.0.0.1:${server.port}`);
      setHouseholdSettingValue("home.access_token", "test-token");
      const client = await owner();
      const res = await client.post("/api/plugins/lock-doors/run", {});
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reply?: { text: string } };
      expect(body.reply?.text).toBe("Locking the front door.");
      expect(seenPath).toBe("/api/services/lock/lock");
    } finally {
      server.stop(true);
    }
  });
});

describe("registerAllPackageNotificationTypes", () => {
  test("the boot-time pass over every bundled package's manifest never throws", () => {
    expect(() => registerAllPackageNotificationTypes()).not.toThrow();
  });
});

describe("warmPackage weather privacy", () => {
  async function householdHome(name: string): Promise<TestClient> {
    const client = await owner();
    const created = await client.post("/api/entities", { kind: "place", place_kind: "map", name, scope: "household", geo: null });
    expect(created.status).toBe(201);
    const place = await created.json() as { id: string };
    expect((await client.put("/api/settings", { scope: "household", key: "household.home", value: place.id })).status).toBe(200);
    __resetSettingsCacheForTests();
    expect(getHouseholdSettingValue("household.home")).toBe(place.id);
    __resetWarmStateForTests();
    // FLAKE-LOAD-01 (cause b): the weather package's on-disk response cache lives in the data dir every file of the shard shares, so an earlier
    // file's Portland forecast answered the second request and "2 calls" became 1. Each warm test starts with no cached weather.
    __clearPackageCacheDirForTests("weather");
    return client;
  }

  test("no home means no request and no place in the skip log", async () => {
    await owner();
    const weather = loadPackage("weather");
    expect(weather.ok).toBe(true);
    if (!weather.ok) return;
    const oldFetch = globalThis.fetch, oldInfo = console.info;
    const lines: string[] = []; let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response(); }) as unknown as typeof fetch;
    console.info = (line: string) => lines.push(line);
    try { await warmPackage("weather", weather.value.manifest); }
    finally { globalThis.fetch = oldFetch; console.info = oldInfo; }
    expect(calls).toBe(0);
    expect(lines).toEqual(["[warm] weather skipped: no home place"]);
    expect(lines.join(" ")).not.toContain("Seattle");
  });

  test("warm ignores missing, extra, and non-home manifest key values", async () => {
    await householdHome("Portland, Oregon");
    const weather = loadPackage("weather");
    expect(weather.ok).toBe(true);
    if (!weather.ok) return;
    const calls: Array<{ url: string; headers: Headers }> = [];
    const oldFetch = globalThis.fetch;
    globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
      const url = String(input); if (!url.startsWith("http://127.0.0.1")) calls.push({ url, headers: new Headers(init?.headers) }); // the hub's own moon call is loopback, not an outside request
      if (url.includes("geocoding-api.open-meteo.com")) return Response.json({ results: [{ latitude: 45.52, longitude: -122.68, name: "Portland", admin1: "Oregon", country: "United States" }] });
      return Response.json({ current: { temperature_2m: 60, weather_code: 0 }, hourly: { time: [], temperature_2m: [] }, daily: { time: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_probability_max: [] } });
    }) as unknown as typeof fetch;
    try { await warmPackage("weather", { ...weather.value.manifest, warm: { keys: [{ surprise: "Another City" }, { place: "Seattle", extra: "ignored" }] } }); }
    finally { globalThis.fetch = oldFetch; }
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("name=Portland");
    expect(calls.map((call) => call.url).join(" ")).not.toMatch(/Seattle|Another%20City|__HOME_PLACE__/);
    expect(calls.every((call) => call.headers.get("user-agent") === HOME_USER_AGENT)).toBe(true);
  });


  test("failed warm log contains no place, URL, or query", async () => {
    await householdHome("Secret Place");
    const weather = loadPackage("weather");
    expect(weather.ok).toBe(true);
    if (!weather.ok) return;
    const oldFetch = globalThis.fetch, oldError = console.error;
    const lines: string[] = [];
    globalThis.fetch = (async () => new Response("failure", { status: 503 })) as unknown as typeof fetch;
    console.error = (line: string) => lines.push(line);
    try { await warmPackage("weather", weather.value.manifest); }
    finally { globalThis.fetch = oldFetch; console.error = oldError; }
    expect(lines).toHaveLength(1);
    expect(lines.join(" ")).not.toMatch(/Secret Place|https?:|[?&](name|latitude|longitude)=/i);
  });

  test("manifest privacy row names the background refresh", () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGES_DIR, "weather", "manifest.json"), "utf8"));
    expect(manifest.data_sources[0].when).toContain("about once an hour in the background");
  });
});

describe("warmPackage generic behavior", () => {
  test("a runPlugin failure is logged, never thrown or silent", async () => {
    await owner();
    const math = loadPackage("math");
    expect(math.ok).toBe(true);
    if (!math.ok) return;
    const originalError = console.error;
    const lines: string[] = [];
    console.error = (line: string) => lines.push(line);
    try {
      await expect(warmPackage("math", { ...math.value.manifest, warm: { keys: [{}] } })).resolves.toBeUndefined();
    } finally {
      console.error = originalError;
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[warm\] math failed: /);
  });

  test("no warm.keys declared is a no-op", async () => {
    const math = loadPackage("math");
    expect(math.ok).toBe(true);
    if (!math.ok) return;
    const originalError = console.error;
    const lines: string[] = [];
    console.error = (line: string) => lines.push(line);
    try {
      await expect(warmPackage("math", { ...math.value.manifest, warm: undefined })).resolves.toBeUndefined();
    } finally {
      console.error = originalError;
    }
    expect(lines).toEqual([]);
  });
});

describe("shared outbound User-Agent", () => {
  test("the Home User-Agent literal is defined in one source file across src and packages", () => {
    const roots = [join(PACKAGES_DIR, "..", "src"), PACKAGES_DIR];
    const hits: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) visit(path);
        else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
          const source = readFileSync(path, "utf8");
          if (/MaiPai-Home\/1\.0/.test(source) || /MaiPaiHome\//.test(source)) hits.push(path);
        }
      }
    };
    roots.forEach(visit);
    expect(hits).toEqual([join(PACKAGES_DIR, "..", "src", "lib", "outbound.ts")]);
  });
});

// FAST-03 (docs/BACKLOG.md's 2026-09-12 chat block): one sentence per
// package that a person would say, because it is read in three places:
// the store card, the native tool description the chat model sees, and
// the confirm prompt ("Do you want me to ...?"), where a date, a
// parenthesis or a developer note gets spoken aloud.
describe("every bundled package's description is one sentence a person would say (FAST-03)", () => {
  // Tighter than the work order's `[^()]` body: no period, question
  // mark or exclamation inside, so a two-sentence description cannot
  // pass as one (a code review on this item).
  const RULE = /^[A-Z][^().?!]{10,118}\.$/;
  // Bundled directories only: listPackageIds() also lists installs recorded in the shared store by other test files in the same process.
  const bundledIds = readdirSync(PACKAGES_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  for (const id of bundledIds) {
    test(`${id}: one imperative sentence, at most 120 characters, no parentheses, no year`, () => {
      const loaded = loadManifestOnly(id);
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const description = loaded.value.description;
      expect(description).toMatch(RULE);
      expect(description).not.toMatch(/\b\d{4}\b/);
      expect(description.length).toBeLessThanOrEqual(120);
    });
  }
});

// MANIFEST-REFUSAL-01 (fixes getmaipai/home#166): the live incident
// (2026-09-26) had every bundled manifest fail validation against the
// still-running process's older schema with nothing logged anywhere -
// a household member just saw a refusal two hours later. This proves
// the loader itself now warns the moment a manifest stops validating,
// exactly once per real change (mtime), never once per read - the
// manifest here fails Zod validation on every single call (it is never
// cached the way a valid one is), so a naive "log on every read" would
// have flooded the log on every turn that ever tries this tool.
describe("loadManifestOnly: a manifest that fails validation is warned about once per change, not once per read", () => {
  const TEST_PKG_DIR = installedPackageVersionDir("broken-pkg", "1.0.0");
  const MANIFEST_PATH = join(TEST_PKG_DIR, "manifest.json");

  afterEach(() => {
    rmSync(TEST_PKG_DIR, { recursive: true, force: true });
    __resetPackageCachesForTests();
  });

  test("one warning for two reads of the same manifest, a second warning once it's edited", () => {
    db.insert(packageInstalls)
      .values({
        packageId: "broken-pkg",
        version: "1.0.0",
        previousVersion: null,
        channel: "stable",
        sourceCommit: "test",
        permissions: "[]",
        installedAt: "2026-01-01T00:00:00.000Z",
      })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(MANIFEST_PATH, JSON.stringify({ id: "broken-pkg", not_a_real_field: true }));

    const warnSpy = spyOn(console, "warn");
    try {
      const first = loadManifestOnly("broken-pkg");
      expect(first.ok).toBe(false);
      const second = loadManifestOnly("broken-pkg");
      expect(second.ok).toBe(false);
      expect(warnSpy.mock.calls.length).toBe(1);

      // Touch the file: a distinct mtime is the loader's own signal
      // that the manifest genuinely changed, forced explicitly rather
      // than trusting two writeFileSync calls a few microseconds apart
      // to land on different filesystem-reported millisecond values.
      writeFileSync(MANIFEST_PATH, JSON.stringify({ id: "broken-pkg", still_not_a_real_field: true }));
      utimesSync(MANIFEST_PATH, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));

      // AUDIT-PERF-01: the file stat is kept for 5 s; an install, rollback or removal drops it, and so does this.
      expect(loadManifestOnly("broken-pkg").ok).toBe(false);
      expect(warnSpy.mock.calls.length).toBe(1);
      invalidateManifestStats();
      const third = loadManifestOnly("broken-pkg");
      expect(third.ok).toBe(false);
      expect(warnSpy.mock.calls.length).toBe(2);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

// PROJECT-PKGTYPE-01: a real "project"-kind manifest + plan.json pair on
// disk, loaded through loadManifestOnly()/loadProjectPackage() and
// registered through registerAllPackageProjectTypes() - the loader
// proven against a real fixture package, not just commons' own
// round-trip fixture (which only proves the SCHEMA, never that this
// repo's own loader and registration wiring actually reads one off
// disk). Mirrors the "broken-pkg" fixture above: installedPackageVersionDir()
// + a packageInstalls row, so resolvePackageDir() resolves here without
// touching backend/packages/ at all.
describe("PROJECT-PKGTYPE-01: registerAllPackageProjectTypes() loads a real project-kind fixture package", () => {
  const TEST_PKG_DIR = installedPackageVersionDir("test-project-fixture", "1.0.0");
  const MANIFEST_PATH = join(TEST_PKG_DIR, "manifest.json");
  const PLAN_PATH = join(TEST_PKG_DIR, "plan.json");

  afterEach(() => {
    rmSync(TEST_PKG_DIR, { recursive: true, force: true });
    __resetPackageCachesForTests();
    __resetProjectTypesForTests();
  });

  test("a real manifest.json + plan.json pair registers as a real ProjectType, args filled into promptTemplate", () => {
    db.insert(packageInstalls)
      .values({
        packageId: "test-project-fixture",
        version: "1.0.0",
        previousVersion: null,
        channel: "stable",
        sourceCommit: "test",
        permissions: "[]",
        installedAt: "2026-01-01T00:00:00.000Z",
      })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(
      MANIFEST_PATH,
      JSON.stringify({
        id: "test-project-fixture",
        version: "0.1.0",
        kind: "project",
        category: "Family",
        display: "Test project fixture",
        description: "A fixture project type for loader tests.",
        author: "test",
        license: "AGPL-3.0",
        args: { type: "object", required: ["topic"], properties: { topic: { type: "string" } } },
        incognito: "unaffected",
        platforms: ["home"],
        min_role: "adult",
        consequential: false,
        offline: "full",
        min_app: "0.1.0",
        tier: 0,
      }),
    );
    writeFileSync(
      PLAN_PATH,
      JSON.stringify({
        steps: [{ id: "draft", kind: "text", needs: [], params: { role: "chat", promptTemplate: "Write about {topic}.", inputs: [] } }],
        ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 },
      }),
    );

    expect(loadManifestOnly("test-project-fixture").ok).toBe(true);
    expect(loadProjectPackage("test-project-fixture").ok).toBe(true);

    registerAllPackageProjectTypes();
    const registered = getProjectType("test-project-fixture");
    expect(registered).toBeDefined();
    expect(registered?.title).toBe("Test project fixture");
    expect(registered?.minRole).toBe("adult");

    const plan = registered!.buildPlan({ topic: "dinosaurs" });
    const step = plan.steps[0] as { params: { promptTemplate: string } };
    expect(step.params.promptTemplate).toBe("Write about dinosaurs.");
  });

  test("a plan.json with an unbound {arg} placeholder is refused and skipped, not registered", () => {
    db.insert(packageInstalls)
      .values({
        packageId: "test-project-fixture",
        version: "1.0.0",
        previousVersion: null,
        channel: "stable",
        sourceCommit: "test",
        permissions: "[]",
        installedAt: "2026-01-01T00:00:00.000Z",
      })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(
      MANIFEST_PATH,
      JSON.stringify({
        id: "test-project-fixture",
        version: "0.1.0",
        kind: "project",
        category: "Family",
        display: "Test project fixture",
        description: "A fixture project type for loader tests.",
        author: "test",
        license: "AGPL-3.0",
        // No "topic" arg declared at all - the plan below references it.
        args: { type: "object", properties: {} },
        incognito: "unaffected",
        platforms: ["home"],
        min_role: "adult",
        consequential: false,
        offline: "full",
        min_app: "0.1.0",
        tier: 0,
      }),
    );
    writeFileSync(
      PLAN_PATH,
      JSON.stringify({
        steps: [{ id: "draft", kind: "text", needs: [], params: { role: "chat", promptTemplate: "Write about {topic}.", inputs: [] } }],
        ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 },
      }),
    );

    const warnSpy = spyOn(console, "warn");
    try {
      registerAllPackageProjectTypes();
      expect(getProjectType("test-project-fixture")).toBeUndefined();
      expect(warnSpy.mock.calls.length).toBe(1);
      expect(String(warnSpy.mock.calls[0]?.[0])).toContain("not a declared arg");
    } finally {
      warnSpy.mockRestore();
    }
  });

  // A review's own finding: without this check, `{age}` below would
  // have been silently `String()`-ed into the prompt as the literal
  // text "[object Object]" instead of being refused.
  test("an arg declared type: object, referenced in a promptTemplate, is refused rather than silently stringified", () => {
    db.insert(packageInstalls)
      .values({ packageId: "test-project-fixture", version: "1.0.0", previousVersion: null, channel: "stable", sourceCommit: "test", permissions: "[]", installedAt: "2026-01-01T00:00:00.000Z" })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(
      MANIFEST_PATH,
      JSON.stringify({
        id: "test-project-fixture",
        version: "0.1.0",
        kind: "project",
        category: "Family",
        display: "Test project fixture",
        description: "A fixture project type for loader tests.",
        author: "test",
        license: "AGPL-3.0",
        args: { type: "object", required: ["age"], properties: { age: { type: "object" } } },
        incognito: "unaffected",
        platforms: ["home"],
        min_role: "adult",
        consequential: false,
        offline: "full",
        min_app: "0.1.0",
        tier: 0,
      }),
    );
    writeFileSync(
      PLAN_PATH,
      JSON.stringify({
        steps: [{ id: "draft", kind: "text", needs: [], params: { role: "chat", promptTemplate: "Write for {age}.", inputs: [] } }],
        ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 },
      }),
    );

    const warnSpy = spyOn(console, "warn");
    try {
      registerAllPackageProjectTypes();
      expect(getProjectType("test-project-fixture")).toBeUndefined();
      expect(String(warnSpy.mock.calls[0]?.[0])).toContain("substituting an object or array would silently corrupt the prompt");
    } finally {
      warnSpy.mockRestore();
    }
  });

  // A review's own finding: PackageManifest.safeParse only validates
  // `args` loosely (it's `z.any()`), so a schema-invalid args field
  // (here, an unterminated regex `pattern`) passes manifest validation
  // and only fails once ajv actually tries to compile it - synchronously,
  // inside buildProjectTypeFromManifest(). This proves that throw is
  // caught and the package is skipped, never crashing the whole
  // registration loop (and, unguarded, the hub's boot) over one bad
  // package - registerAllPackageProjectTypes()'s own doc comment's
  // "one bad package can't take down boot" promise, for a throw, not
  // just an `ok: false`.
  test("a manifest args schema ajv can't compile (a throw, not a validation failure) is warned about and skipped, never crashes registration", () => {
    db.insert(packageInstalls)
      .values({ packageId: "test-project-fixture", version: "1.0.0", previousVersion: null, channel: "stable", sourceCommit: "test", permissions: "[]", installedAt: "2026-01-01T00:00:00.000Z" })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(
      MANIFEST_PATH,
      JSON.stringify({
        id: "test-project-fixture",
        version: "0.1.0",
        kind: "project",
        category: "Family",
        display: "Test project fixture",
        description: "A fixture project type for loader tests.",
        author: "test",
        license: "AGPL-3.0",
        args: { type: "object", properties: { topic: { type: "string", pattern: "(" } } },
        incognito: "unaffected",
        platforms: ["home"],
        min_role: "adult",
        consequential: false,
        offline: "full",
        min_app: "0.1.0",
        tier: 0,
      }),
    );
    writeFileSync(
      PLAN_PATH,
      JSON.stringify({
        steps: [{ id: "draft", kind: "text", needs: [], params: { role: "chat", promptTemplate: "hello", inputs: [] } }],
        ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 },
      }),
    );

    const warnSpy = spyOn(console, "warn");
    try {
      expect(() => registerAllPackageProjectTypes()).not.toThrow();
      expect(getProjectType("test-project-fixture")).toBeUndefined();
      expect(String(warnSpy.mock.calls[0]?.[0])).toContain("threw while building");
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("a hyphenated arg name in a promptTemplate is recognized, validated and substituted", () => {
    db.insert(packageInstalls)
      .values({ packageId: "test-project-fixture", version: "1.0.0", previousVersion: null, channel: "stable", sourceCommit: "test", permissions: "[]", installedAt: "2026-01-01T00:00:00.000Z" })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(
      MANIFEST_PATH,
      JSON.stringify({
        id: "test-project-fixture",
        version: "0.1.0",
        kind: "project",
        category: "Family",
        display: "Test project fixture",
        description: "A fixture project type for loader tests.",
        author: "test",
        license: "AGPL-3.0",
        args: { type: "object", required: ["reader-age"], properties: { "reader-age": { type: "integer" } } },
        incognito: "unaffected",
        platforms: ["home"],
        min_role: "adult",
        consequential: false,
        offline: "full",
        min_app: "0.1.0",
        tier: 0,
      }),
    );
    writeFileSync(
      PLAN_PATH,
      JSON.stringify({
        steps: [{ id: "draft", kind: "text", needs: [], params: { role: "chat", promptTemplate: "For age {reader-age}.", inputs: [] } }],
        ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 },
      }),
    );

    registerAllPackageProjectTypes();
    const registered = getProjectType("test-project-fixture");
    expect(registered).toBeDefined();
    const plan = registered!.buildPlan({ "reader-age": 7 });
    const step = plan.steps[0] as { params: { promptTemplate: string } };
    expect(step.params.promptTemplate).toBe("For age 7.");
  });

  test("a nullable-union arg type (JSON-Schema array [\"string\",\"null\"]) is accepted in a promptTemplate", () => {
    db.insert(packageInstalls)
      .values({ packageId: "test-project-fixture", version: "1.0.0", previousVersion: null, channel: "stable", sourceCommit: "test", permissions: "[]", installedAt: "2026-01-01T00:00:00.000Z" })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(
      MANIFEST_PATH,
      JSON.stringify({
        id: "test-project-fixture",
        version: "0.1.0",
        kind: "project",
        category: "Family",
        display: "Test project fixture",
        description: "A fixture project type for loader tests.",
        author: "test",
        license: "AGPL-3.0",
        args: { type: "object", required: ["topic"], properties: { topic: { type: ["string", "null"] } } },
        incognito: "unaffected",
        platforms: ["home"],
        min_role: "adult",
        consequential: false,
        offline: "full",
        min_app: "0.1.0",
        tier: 0,
      }),
    );
    writeFileSync(
      PLAN_PATH,
      JSON.stringify({
        steps: [{ id: "draft", kind: "text", needs: [], params: { role: "chat", promptTemplate: "Write about {topic}.", inputs: [] } }],
        ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 },
      }),
    );

    registerAllPackageProjectTypes();
    expect(getProjectType("test-project-fixture")).toBeDefined();
  });

  // A re-review's own finding: without filtering by kind before calling
  // loadProjectPackage(), an ordinary package's own manifest failure
  // (nothing to do with plan.json) got a second, misleading "project
  // plan failed to load" warning on top of loadManifestOnly()'s own
  // correct one - registerAllPackageProjectTypes()'s own doc comment's
  // "skipped without a warning" promise, broken for exactly the wrong
  // packages (every ordinary one with a broken manifest, not project
  // packages at all).
  test("a broken, non-project manifest gets loadManifestOnly()'s own one warning, never a second 'project plan failed' one", () => {
    db.insert(packageInstalls)
      .values({ packageId: "test-project-fixture", version: "1.0.0", previousVersion: null, channel: "stable", sourceCommit: "test", permissions: "[]", installedAt: "2026-01-01T00:00:00.000Z" })
      .run();
    mkdirSync(TEST_PKG_DIR, { recursive: true });
    writeFileSync(MANIFEST_PATH, JSON.stringify({ id: "test-project-fixture", not_a_real_field: true }));

    const warnSpy = spyOn(console, "warn");
    try {
      registerAllPackageProjectTypes();
      expect(getProjectType("test-project-fixture")).toBeUndefined();
      expect(warnSpy.mock.calls.length).toBe(1);
      expect(String(warnSpy.mock.calls[0]?.[0])).toContain("manifest failed validation");
      expect(String(warnSpy.mock.calls[0]?.[0])).not.toContain("project plan failed to load");
    } finally {
      warnSpy.mockRestore();
    }
  });
});

// PROJECT-PACK-01: the real bundled bedtime-storybook package
// (backend/packages/bedtime-storybook/), the first real "project"-kind
// catalog package - proving registerAllPackageProjectTypes() actually
// picks up a package that lives where every real package lives
// (backend/packages/, resolved through resolvePackageDir()'s bundled
// fallback), not just the installedPackageVersionDir()+packageInstalls
// fixture the describe block above already covers for the generic
// loader. No packageInstalls row, no writeFileSync: the package is
// already on disk, the same way "the bundled remember package" (top of
// this file) proves an ordinary plugin without writing one either.
describe("PROJECT-PACK-01: the real bundled bedtime-storybook package", () => {
  afterEach(() => {
    __resetProjectTypesForTests();
  });

  test("is discoverable and its manifest + plan.json validate against spec's schemas", () => {
    expect(listPackageIds()).toContain("bedtime-storybook");
    const manifest = loadManifestOnly("bedtime-storybook");
    expect(manifest.ok).toBe(true);
    if (!manifest.ok) return;
    expect(manifest.value.kind).toBe("project");
    expect(manifest.value.permissions).toContain("artifact:write");

    const loaded = loadProjectPackage("bedtime-storybook");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.plan.steps.map((s) => (s as { id: string }).id)).toEqual(["outline", "chapter-1", "chapter-2", "chapter-3", "book"]);
  });

  test("registerAllPackageProjectTypes() registers it as a real ProjectType", () => {
    registerAllPackageProjectTypes();
    const registered = getProjectType("bedtime-storybook");
    expect(registered).toBeDefined();
    expect(registered?.title).toBe("Bedtime storybook");
    expect(registered?.minRole).toBe("child");
    expect(registered?.consequential).toBe(true);
  });

  // The five-step fan-out/fan-in shape (outline -> three chapters that
  // each need only "outline", never each other -> the assemble step)
  // is the whole point of this package: it proves the dependency walker
  // on a real package, not just a single text step PROJECT-RUN-01's own
  // tests already cover. Asserted directly against the loaded plan.json
  // rather than only through buildPlan(), so a future edit to the
  // fixture's needs/inputs can't drift from what this test believes it
  // is proving.
  test("chapter-1/2/3 each depend only on outline, never on each other, proving the fan-out", () => {
    const loaded = loadProjectPackage("bedtime-storybook");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const steps = loaded.value.plan.steps as unknown as { id: string; needs: string[] }[];
    for (const chapterId of ["chapter-1", "chapter-2", "chapter-3"]) {
      const step = steps.find((s) => s.id === chapterId);
      expect(step?.needs).toEqual(["outline"]);
    }
    const book = steps.find((s) => s.id === "book");
    expect(book?.needs).toEqual(["chapter-1", "chapter-2", "chapter-3"]);
  });

  test("buildPlan() fills topic and defaults reader_age, leaving the runner's own {{outline}} step-output slot untouched", () => {
    registerAllPackageProjectTypes();
    const projectType = getProjectType("bedtime-storybook");
    expect(projectType).toBeDefined();
    if (!projectType) return;

    const plan = projectType.buildPlan({ topic: "a trip to the moon" });
    expect(plan.ceilings).toEqual({ maxWallSeconds: 480, maxGeneratorJobs: 1 });
    const steps = plan.steps as unknown as { id: string; params: { promptTemplate?: string } }[];
    const outline = steps.find((s) => s.id === "outline");
    expect(outline?.params.promptTemplate).toContain("a trip to the moon");
    // default reader_age (6) filled in since the model didn't supply one.
    expect(outline?.params.promptTemplate).toContain("6-year-old");
    const chapter1 = steps.find((s) => s.id === "chapter-1");
    // The arg slot is filled; the runner's own {{outline}} step-output
    // placeholder is left exactly as-is for steps.ts's renderTemplate()
    // to fill once the project actually runs (fromManifest.ts's own
    // planFilledWith() contract).
    expect(chapter1?.params.promptTemplate).toContain("6-year-old");
    expect(chapter1?.params.promptTemplate).toContain("{{outline}}");
  });

  test("buildPlan() honors an explicit reader_age", () => {
    registerAllPackageProjectTypes();
    const projectType = getProjectType("bedtime-storybook");
    if (!projectType) throw new Error("bedtime-storybook did not register");
    const plan = projectType.buildPlan({ topic: "a brave little fox", reader_age: 9 });
    const steps = plan.steps as unknown as { id: string; params: { promptTemplate?: string } }[];
    const outline = steps.find((s) => s.id === "outline");
    expect(outline?.params.promptTemplate).toContain("9-year-old");
  });
});

describe("NAT-01 bench seam: runPlugin and seeded outcomes", () => {
  afterEach(() => __setSeededOutcomesForBench(null));

  async function actor() {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  }

  test("default path: with nothing seeded, a package runs as before (argument validation still refuses)", async () => {
    const sage = await actor();
    const result = await runPlugin("math", sage, {});
    expect(result).toMatchObject({ ok: false, status: 400, code: "bad_arguments" });
  });

  test("override: a seeded package answers with the seeded typed result, other packages are untouched", async () => {
    const sage = await actor();
    const seeded = { reply: { text: "70% chance of rain this afternoon." }, actions: [], data: { precipitation_probability: 70 } };
    __setSeededOutcomesForBench({ weather: seeded });
    const result = await runPlugin("weather", sage, { place: "Springfield" });
    expect(result).toEqual({ ok: true, value: seeded });
    expect(await runPlugin("math", sage, {})).toMatchObject({ ok: false, status: 400 });
  });
});
