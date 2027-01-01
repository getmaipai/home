// VIDEO-CREATE-01 (V1a, docs/design/video-create-2026-11-01.md): Make a video from words on the Create page. Adults on their own screen only
// (rule 0); one generation definition (runGenerateVideo, shared with the chat tool); the recipe list is one list served as package data;
// the clip is a kept Library file with no chat behind it; the three Create pages are invisible and refused below adult.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { db } from "@/db";
import { attachments, videoJobs } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { getVideoJobFor } from "@/lib/videos/jobs";
import { VIDEO_LOOKS, VIDEO_VOICES, VIDEO_RECIPES, videoLookFor, videoRecipeFor, withVideoLook, withVideoRecipe, withVideoVoices, videoVoicesFor } from "@/lib/videos/recipes";
import { MAX_NEEDS_ADMIN_LINE } from "@/lib/tiers";
import { QUICK_MAX_SECONDS, DETAILED_MAX_SECONDS } from "@/lib/videos/quality";
import { videoTierSegment } from "@/lib/media/videoCreateApp";
import { __resetVideoAdapterCacheForTests } from "@/lib/videos/adapters";
import { installFakeVideoStack, type FakeVideoStack } from "./videoFixture";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __setVideoStatusForTests, dropVideoStatusCache, readyVideoStatusForTests } from "@/lib/videos/ready";
import { until } from "./pictureFixture";
import type { PersonRow } from "@/types";
import sharp from "sharp";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { storeFile } from "@/lib/attachments";
import { __setAgeCheckRunnerForTests } from "@/lib/pictures/ageCheck";
import { PACKAGES_DIR } from "@/lib/paths";
import { people as peopleTable } from "@/db/schema";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { videoSizeFor } from "@/lib/videos/quality";
import { flatBody } from "./support/createPage";
import { PageNodeSchema } from "@/kit/schema/types";
// 534d4c229 (VIDEO-WAN-HIDE-01): an adult's Standard clip is made on the sound maker, so its size is the code's own Standard size for it, not the removed quick model's 832x480.
const boostSize = (portrait: boolean): string => videoSizeFor("ltx25", "detailed", portrait, readyVideoStatusForTests({ ltx25: "ready" }));
const standardSize = (portrait: boolean): string => videoSizeFor("ltx25", "quick", portrait, readyVideoStatusForTests({ ltx25: "ready" }));


let fake: FakeVideoStack;
beforeEach(() => { resetDb(); __resetVideoAdapterCacheForTests(); fake = installFakeVideoStack(); });
afterEach(() => { fake.restore(); __setVideoStatusForTests(undefined); });

async function household() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const signIn = async (displayName: string, role: string, extra: Record<string, unknown> = {}) => {
    const made = await owner.post("/api/people", { displayName, role, secret: "0000", ...extra });
    const created = (await made.json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: created.id, secret: "0000" });
    return { client, id: created.id };
  };
  const adult = await signIn("Marlow", "adult");
  const teen = await signIn("Nova", "teen", { birthdate: "2011-03-01" });
  const child = await signIn("Sprout", "child", { birthdate: "2018-03-01" });
  const ownerRow = db.select().from(peopleTable).where(eq(peopleTable.displayName, "Sage")).get()! as PersonRow;
  return { owner, ownerRow, adult, teen, child };
}
/** The prompt bar sits in the aside of the page's split view (VIDEO-CREATE-02). */
function promptBarOf(body: Array<Record<string, any>>): Record<string, any> | undefined {
  for (const node of body) {
    if (node.type === "prompt_bar") return node;
    const hit = promptBarOf([...(node.main ?? []), ...(node.aside ?? [])]);
    if (hit) return hit;
  }
  return undefined;
}
const BOAT = "A paper boat floats down a rainy street, soft evening light";

describe("recipes: one list in one place", () => {
  test("Create's media stage polls while waiting and the page passes the kit schema", () => {
    const page = JSON.parse(readFileSync(join(PACKAGES_DIR, "video", "pages", "create.json"), "utf8"));
    const stage = (() => { const find = (n: any): any => n && typeof n === "object" ? (n.type === "media_stage" ? n : Object.values(n).map(find).find(Boolean)) : undefined; return find(page.body); })();
    expect(stage?.poll_while).toEqual({ field: "stage_state", values: ["waiting"] });
    expect(PageNodeSchema.safeParse(page).success).toBe(true);
    expect(page.body[0].type).toBe("tabs");
    expect(page.body.at(-1)).toMatchObject({ type: "prompt_bar", placement: "console" });
    expect(page.body.at(-1).layout).toBeUndefined();
  });

  test("about eight, each with an id, a label and wording; found by id or label; appended after the words", () => {
    expect(VIDEO_RECIPES.length).toBe(8);
    expect(new Set(VIDEO_RECIPES.map((r) => r.id)).size).toBe(8);
    expect(videoRecipeFor("Slow orbit")?.id).toBe("slow-orbit");
    expect(videoRecipeFor("dolly-in")?.label).toBe("Dolly in");
    expect(videoRecipeFor("nonsense")).toBeNull();
    const dolly = videoRecipeFor("dolly-in")!;
    expect(withVideoRecipe("a quiet lake.", dolly)).toBe(`a quiet lake. ${dolly.wording}.`);
    expect(withVideoRecipe("a quiet lake", null)).toBe("a quiet lake");
  });
  test("the package serves the list as data to an adult and not to a child or teen", async () => {
    const { adult, teen, child } = await household();
    const rows = await (await adult.client.post("/api/plugins/video/data/recipes", {})).json() as Array<{ id: string; label: string; hint: string }>;
    expect(rows.map((r) => r.id)).toEqual(VIDEO_RECIPES.map((r) => r.id));
    expect(rows[0]).toEqual({ id: "dolly-in", label: "Dolly in", hint: expect.any(String) });
    for (const other of [teen, child]) expect((await other.client.post("/api/plugins/video/data/recipes", {})).status).toBe(404);
    // VIDEO-UI-06: the scopes of the three old pages are gone (the feed replaced them); an unknown scope answers nothing.
    for (const scope of ["starters", "making", "last", "newest", "nonsense"]) expect(await (await adult.client.post("/api/plugins/video/data/recipes", { scope })).json()).toEqual([]);
  });
  test("STYLES-04: the style-suggestions scope answers matches for the typed words, nothing for empty words or a child", async () => {
    const { adult, child } = await household();
    const q = async (text: string) => await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "style-suggestions", q: text })).json() as Array<{ id: string; name: string; kind: string }>;
    expect(await q("")).toEqual([]);
    expect(await q("zzzz qqqq")).toEqual([]);
    expect((await child.client.post("/api/plugins/video/data/recipes", { scope: "style-suggestions", q: "clay" })).status).toBe(404);
  });
  test("STYLES-04: the Create page asks for style suggestions with the prompt", () => {
    const page = JSON.parse(readFileSync(join(PACKAGES_DIR, "video", "pages", "create.json"), "utf8"));
    const find = (n: any): any => (n && typeof n === "object" ? (n.type === "prompt_bar" ? n : Object.values(n).map(find).find(Boolean)) : undefined);
    expect(find(flatBody(page.body)).style_suggest.rows.params).toEqual({ scope: "style-suggestions", q: "$state.prompt" });
  });
});

describe("POST /api/videos/make", () => {
  test("a child and a teen are refused with a plain line and nothing reaches the Stack", async () => {
    const { teen, child } = await household();
    for (const who of [child, teen]) {
      const res = await who.client.post("/api/videos/make", { prompt: BOAT });
      expect(res.status).toBe(403);
      const body = await res.json() as { error: string };
      expect(body.error).toBe(NOT_AVAILABLE_HERE); // UNSEEN-01: no age or role as the reason
    }
    expect(fake.submitted).toHaveLength(0);
  });

  test("IVY-CHECK-01: the clip is still made, and the response lists what the prompt check found", async () => {
    const { adult } = await household();
    const res = await adult.client.post("/api/videos/make", { prompt: `${BOAT}, no blur`, seconds: 5 });
    expect(res.status).toBe(200);
    const body = await res.json() as { prompt_notes: string[] };
    expect(body.prompt_notes).toHaveLength(1);
    expect(body.prompt_notes[0]).toContain("no blur");
    expect(fake.submitted).toHaveLength(1);
  });

  test("an adult starts a clip from words: the card is returned, the recipe wording goes to the Stack and not onto the card, portrait changes the size", async () => {
    const { adult } = await household();
    const res = await adult.client.post("/api/videos/make", { prompt: BOAT, orientation: "portrait", recipe: "dolly-in" });
    expect(res.status).toBe(200);
    const card = await res.json() as { id: string; conversation_id: string | null; items: Array<{ id: string; prompt: string; state: string }> };
    expect(card.conversation_id).toBeNull();
    expect(card.items[0]!.prompt).toBe(BOAT);
    expect(fake.submitted).toHaveLength(1);
    const sent = fake.submitted[0]!;
    expect(String(sent.prompt)).toStartWith(BOAT);
    expect(String(sent.prompt)).toContain(videoRecipeFor("dolly-in")!.wording);
    expect(sent.size).toBe(standardSize(true));
    expect(sent.audience).toBe("adult");
    // While it is made the Make page lists it; when it finishes it is a kept Library file the person can open.
    const actor = db.select().from(peopleTable).where(eq(peopleTable.id, (await (await adult.client.get("/api/auth/me")).json() as { id: string }).id)).get()! as PersonRow;
    await until(() => getVideoJobFor(actor, card.id)?.state === "done");
    const job = getVideoJobFor(actor, card.id)!;
    const clip = db.select().from(attachments).where(eq(attachments.id, job.files[0]!.id)).get()!;
    expect(clip.retention).toBe("kept");
    expect(clip.conversationId).toBeNull();
    expect(clip.provenance.startsWith("video-gen:")).toBe(true);
    const file = await adult.client.get(`/api/videos/jobs/${card.id}/files/${job.files[0]!.id}`);
    expect(file.status).toBe(200);
    // AUDIT-DUP-NET-01: the clip route answers Range through the one serveBytes (suffix = last bytes, start past the end = 416).
    const size = Number(file.headers.get("content-length"));
    const clipUrl = `/api/videos/jobs/${card.id}/files/${job.files[0]!.id}`;
    const tail = await adult.client.get(clipUrl, { Range: "bytes=-2" });
    expect(tail.status).toBe(206); expect(tail.headers.get("content-range")).toBe(`bytes ${size - 2}-${size - 1}/${size}`);
    const past = await adult.client.get(clipUrl, { Range: `bytes=${size}-` });
    expect(past.status).toBe(416); expect(past.headers.get("content-range")).toBe(`bytes */${size}`);
    expect((await adult.client.get(clipUrl, { Range: `bytes=0-${size + 50}` })).headers.get("content-range")).toBe(`bytes 0-${size - 1}/${size}`);
    const feed = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json() as Array<Record<string, any>>;
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ id: card.id, prompt: BOAT, status: "ready", state: "done", percent: 100, favorite: false, phase: null, error: null });
    expect(feed[0]!.src).toBe(`/api/videos/jobs/${card.id}/files/${clip.id}`);
    expect(feed[0]!.still).toContain(`/api/videos/jobs/${card.id}/files/`);
    const made = await (await adult.client.post("/api/plugins/video/data/made-at-home", { limit: 200 })).json() as Array<{ id: string }>;
    expect(made.map((r) => r.id)).toContain(clip.id);
  });

  test("a clip being made is the newest feed row with a plain status line", async () => {
    const { adult } = await household();
    fake.pollsToFinish = 1000;
    await adult.client.post("/api/videos/make", { prompt: BOAT });
    const rows = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json() as Array<{ prompt: string; status: string; phase: string; src: string | null }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.prompt).toBe(BOAT);
    expect(["queued", "generating"]).toContain(rows[0]!.status);
    expect(rows[0]!.phase.length).toBeGreaterThan(5);
    expect(rows[0]!.src).toBeNull();
  });

  test("a second clip while one is being made is refused with the Stack's own plain line", async () => {
    const { adult } = await household();
    fake.pollsToFinish = 1000;
    expect((await adult.client.post("/api/videos/make", { prompt: BOAT })).status).toBe(200);
    const again = await adult.client.post("/api/videos/make", { prompt: BOAT });
    expect(again.status).toBe(422);
    expect((await again.json() as { error: string }).error).toContain("already have a video");
  });

  test("Max without an admin's OK is refused with one plain line; Standard and Boost go through", async () => {
    const { adult } = await household();
    const refused = await adult.client.post("/api/videos/make", { prompt: BOAT, tier: "max" });
    expect(refused.status).toBe(422);
    expect((await refused.json() as { error: string }).error).toBe(MAX_NEEDS_ADMIN_LINE);
    expect(fake.submitted).toHaveLength(0);
    expect((await adult.client.post("/api/videos/make", { prompt: BOAT, tier: "standard" })).status).toBe(200);
  });

  test("words that are too short are refused; a Stack that refuses the job later shows its plain reason on the feed row", async () => {
    const { adult } = await household();
    expect((await adult.client.post("/api/videos/make", { prompt: "hi" })).status).toBe(400);
    fake.refuseSubmit = { status: 422, code: "unsupported", error: "That size is not supported." };
    expect((await adult.client.post("/api/videos/make", { prompt: BOAT })).status).toBe(200);
    let rows: Array<{ state: string; status: string; error: string }> = [];
    for (let i = 0; i < 80 && rows[0]?.state !== "failed"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      rows = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json() as typeof rows;
    }
    expect(rows[0]?.state).toBe("failed");
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.error.length).toBeGreaterThan(10);
  });
});

describe("the Create page and the make action", () => {
  test("shows Standard's ten-second choice while the Stack has not answered yet", async () => {
    const { adult } = await household();
    __setVideoStatusForTests(null);
    const page = await (await adult.client.get("/api/plugins/video/pages/create")).json() as { body: Array<Record<string, any>> };
    expect((page.body.at(-1) as any).chips.find((chip: { state: string }) => chip.state === "seconds")!.options.map((option: { value: number }) => option.value)).toEqual([QUICK_MAX_SECONDS, 10]);
  });

  test("the served Create page leads with a compact prompt bar and offers the recipes, lengths and allowed levels", async () => {
    const { adult } = await household();
    __setVideoStatusForTests(readyVideoStatusForTests()); // this test was written for the status the fixture used before it reported the sound maker ready (534d4c229)
    const page = await (await adult.client.get("/api/plugins/video/pages/create")).json() as { body: Array<Record<string, any>> };
    const bar = page.body.at(-1) as any;
    expect(bar.submit.call.target).toBe("/api/plugins/video/actions/make");
    const chip = (state: string) => bar.chips.find((c: { state: string }) => c.state === state);
    expect(chip("orientation").options.map((o: { value: string }) => o.value)).toEqual(["landscape", "portrait"]);
    expect(chip("seconds").options.map((o: { value: number }) => o.value)).toEqual([QUICK_MAX_SECONDS, 10]);
    expect(chip("camera").options.map((o: { value: string }) => o.value)).toEqual(["none", ...VIDEO_RECIPES.map((r) => r.id)]);
    // Levels (VIDEO-TIERS-02): all three always show, Standard first and enabled; Boost and Max stay listed with a reason when this person cannot pick them.
    const adultRow = db.select().from(peopleTable).where(eq(peopleTable.displayName, "Marlow")).get()! as PersonRow;
    const tiers = (videoTierSegment(adultRow).tiers ?? []) as Array<{ id: string; hint?: string; disabled_reason?: string }>;
    expect(tiers.map((t) => t.id)).toEqual(["standard", "boost", "max"]);
    expect(tiers[0]!.disabled_reason).toBeUndefined();
    for (const tier of tiers.slice(1)) if (tier.hint === undefined) expect((tier.disabled_reason ?? "").length).toBeGreaterThan(10);
    // A level the person may not use is never silently submittable: it carries its reason instead of an enabled hint alone.
    expect(tiers.find((t) => t.id === "max")!.hint).toBeUndefined();
    expect(JSON.stringify(bar.tier)).toContain("max");
    // VIDEO-COMPOSER-03: the quality segment reuses the one per-person tier list.
    const segment = videoTierSegment({ ...adultRow, role: "adult" });
    expect({ ...segment, label: "Quality", presentation: "segment" }).toEqual(bar.tier);
    // The page document itself is not changed by serving it: a second request gets one set of chips, not two.
    const again = await (await adult.client.get("/api/plugins/video/pages/create")).json() as { body: Array<Record<string, any>> };
    // six page chips (with Takes) plus the seven shot-card chips (CREATOR-20b): a second request gets the same set, not a doubled one
    expect(promptBarOf(again.body)!.chips).toHaveLength(15); // one package Length chip plus the remaining controls and shot cards
    // VIDEO-UI-06: the compact Create page keeps the prompt first with no oversized studio heading.
    expect((page as Record<string, any>).surface).toBeUndefined(); // PRO-LOOK-STUDIOS-01: the studio surface is retired
    expect(page.body.at(-1)).toMatchObject({ type: "prompt_bar", placement: "console" });
    expect(bar.layout).toBeUndefined();
    expect(bar.field_size).toBeUndefined();
    expect(chip("look")).toMatchObject({ group: "Style", presentation: "popover" });
    if (bar.tier) expect(bar.tier.presentation).toBe("segment");
    expect(bar.starts).toBe("video");
    expect(bar.submit_label).toBe("Generate");
    expect(bar.references).toEqual([{ state: "start_frame", label: "First frame", kind: "picture", placement: "in_field" }, { state: "cast", label: "Cast", kind: "character", placement: "row", max: 3 }]); // CAST-CREATE-01
    expect(bar.submit.call.args.start_frame).toBe("{start_frame}");
    expect(bar.suggestions).toBeUndefined();
    expect(chip("look")).toMatchObject({ presentation: "popover", group: "Style" });
    expect(chip("camera")).toMatchObject({ presentation: "popover", group: "Style" });
    expect(chip("voices").icon_only).toBe(false);
    const frameChips = bar.chips.filter((entry: { group?: string }) => entry.group === "Frame");
    expect(frameChips).toHaveLength(2);
    expect(frameChips.map((entry: { state: string; label: string }) => [entry.state, entry.label])).toEqual([["seconds", "Length"], ["orientation", "Shape"]]);
    expect(bar.chips.filter((entry: { state: string }) => entry.state === "orientation")).toHaveLength(1);
    expect(bar.chips.filter((entry: { state: string }) => entry.state === "seconds")).toHaveLength(1);
    expect(bar.chips.some((entry: { label: string }) => entry.label === "Frame")).toBe(false);
    expect(chip("orientation")).toMatchObject({ icon_only: false, group: "Frame" });
    expect(chip("seconds")).toMatchObject({ label: "Length", icon_only: false, group: "Frame" });
    expect(chip("look").icon_only).toBe(false); expect(chip("camera").icon_only).toBe(false);
    expect(chip("template").fold).toBe(true); expect(chip("takes").fold).toBe(true); expect(bar.changed_count_chip).toBe("fold");
    // TAKES-02: the time and the engine's state sit under Generate, per level.
    expect(bar.submit_detail.state).toBe("tier");
    expect(bar.submit_detail.labels.standard).toBe("Standard, under a minute");
    expect((bar.chips.find((entry: { state: string }) => entry.state === "orientation") as Record<string, unknown>).group_summary).toBeUndefined();
    expect(JSON.stringify(page.body)).not.toMatch(/\b(GB|RAM|memory|model|credits?|pack)\b/i);
    // The feed sits in a "Your clips" section (the kit's feed has no heading of its own), in the media look with the filters behind one View button.
    const section = flatBody((page.body[0] as any).tabs[0].body).find((node) => node.type === "section") as Record<string, any>;
    expect(section.heading).toBe("Your clips");
    const feedNode = section.children[0] as Record<string, any>;
    expect(feedNode.type).toBe("result_feed");
    expect(feedNode.heading_style).toBeUndefined(); // sentence-case headings, no all-caps eyebrow (pro look)
    // The composer still leads; the newest take's stage (VF-UI-03b) sits right under it, then Templates, then Inspiration (found by heading, not by index).
    expect((flatBody((page.body[0] as any).tabs[0].body) as Record<string, any>[])[0]!.type).toBe("media_stage");
    expect(page.body.at(-1)?.type).toBe("prompt_bar");
    expect(flatBody((page.body[0] as any).tabs[0].body).find((node) => node.heading === "Inspiration")).toMatchObject({ type: "media_shelf", heading: "Inspiration", aspect: "wide", bind: { params: { limit: 4 } } });
    expect((flatBody((page.body[0] as any).tabs[0].body).find((node) => node.heading === "Templates") as Record<string, any>).heading_style).toBeUndefined();
    expect(feedNode).toMatchObject({ look: "media", filters_presentation: "popover" });
    expect(feedNode.poll_while).toEqual({ statuses: ["queued", "generating"], record: { path: "recipes", params: { scope: "job", id: "{id}" } } });
    expect(feedNode.bind.params.scope).toBe("feed");
  });

  // VIDEO-TIERS-02: the level choice never disappears; a person with only Standard pickable still sees Boost and Max, each with its reason.
  test("a Standard-only person is shown all three levels: Standard enabled and default, Boost and Max disabled with a plain reason", async () => {
    const { teen } = await household();
    const row = db.select().from(peopleTable).where(eq(peopleTable.id, teen.id)).get()! as PersonRow;
    const segment = videoTierSegment(row) as { state: string; label: string; default: string; tiers: Array<{ id: string; label: string; hint?: string; disabled_reason?: string }> };
    expect(segment.state).toBe("tier");
    expect(segment.label).toBe("Level");
    expect(segment.default).toBe("standard");
    expect(segment.tiers.map((t) => t.id)).toEqual(["standard", "boost", "max"]);
    expect(segment.tiers[0]!.hint).toBeTruthy();
    expect(segment.tiers[0]!.disabled_reason).toBeUndefined();
    for (const id of ["boost", "max"]) {
      const tier = segment.tiers.find((t) => t.id === id)!;
      expect(tier.hint).toBeUndefined();
      expect((tier.disabled_reason ?? "").length).toBeGreaterThan(10);
      expect(tier.disabled_reason).toMatch(/Settings|admin/);
    }
  });

  // MAX-FIRST-LOAD-01: the segment read the Stack's status without waiting, so the first page after Home started (cold cache) had no Max.
  test("the first Make page after a cold start already offers Max to a person who holds it", async () => {
    const { owner } = await household();
    // The real status read (cold cache), answered by the fake Stack: the fixture's own test status is switched off for this test.
    __setVideoStatusForTests(undefined);
    __setStackClientForTests({} as never);
    fake.ltx25max = "ready";
    dropVideoStatusCache();
    const first = await (await owner.get("/api/plugins/video/pages/create")).json() as { body: Array<Record<string, any>> };
    expect(promptBarOf(first.body)!.tier.tiers.map((t: { id: string }) => t.id)).toContain("max");
    // Not ready on the Stack: a cold first page lists Max disabled with its reason, never a stale yes.
    fake.ltx25max = undefined;
    dropVideoStatusCache();
    const cold = await (await owner.get("/api/plugins/video/pages/create")).json() as { body: Array<Record<string, any>> };
    const coldMax = (promptBarOf(cold.body)!.tier.tiers as Array<{ id: string; hint?: string; disabled_reason?: string }>).find((t) => t.id === "max")!;
    expect(coldMax.hint).toBeUndefined();
    expect((coldMax.disabled_reason ?? "").length).toBeGreaterThan(10);
    __setStackClientForTests(null);
  });

  // MAX-WAIT-REASON-01: a Max clip the Stack holds shows its reason on its feed entry, not "Making your video".
  test("the feed entry says why a held Max clip waits, in plain words", async () => {
    const { adult } = await household();
    const person = db.select().from(peopleTable).where(eq(peopleTable.displayName, "Marlow")).get()! as PersonRow;
    const now = new Date().toISOString();
    db.insert(videoJobs).values({ id: "held-1", personId: person.id, kind: "generate", state: "running", stackJob: "stack-1", percent: 0, phase: "waiting for the computer", prompt: BOAT, request: JSON.stringify({ loras: [], create: {} }), files: "[]", createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
    const rows = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json() as Array<{ status: string; phase: string }>;
    expect(rows[0]!.status).toBe("generating");
    expect(rows[0]!.phase).toBe("Waiting for the computer to finish other work. Your video starts by itself, or tap Cancel.");
    expect(rows[0]!.phase).not.toContain("Making your video");
  });

  test("the prompt bar's submit args fill from the item and the action takes them", async () => {
    const { adult } = await household();
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, orientation: "portrait", seconds: 10, tier: "standard", recipe: "none" });
    expect(res.status).toBe(200);
    expect(fake.submitted[0]!.size).toBe(standardSize(true));
  });

  test("untouched fields arrive as {name} and mean not given; a typed shape, length and recipe name are used", async () => {
    const { adult } = await household();
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, orientation: "{orientation}", seconds: "{seconds}", tier: "{tier}", recipe: "Slow orbit" });
    expect(res.status).toBe(200);
    expect(fake.submitted[0]!.size).toBe(standardSize(false));
    expect(String(fake.submitted[0]!.prompt)).toContain(videoRecipeFor("slow-orbit")!.wording);
  });
  // ONE-COMPOSER-2026-11-13: the From a picture and Animate pages ask for a picture; an empty slot is one plain line and nothing starts.
  test("need_picture refuses an empty Picture slot with one plain line, and starts nothing", async () => {
    const { adult } = await household();
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, start_frame: "{start_frame}", need_picture: true });
    expect(res.status).toBe(422);
    expect((await res.json() as { error: string }).error).toContain("Pick a picture first");
    expect(fake.submitted).toHaveLength(0);
  });
  test("an unknown shape or camera move is a plain 422, and a child or teen cannot reach the action", async () => {
    const { adult, teen, child } = await household();
    const bad = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, orientation: "sideways" });
    expect(bad.status).toBe(422);
    expect((await bad.json() as { error: string }).error).toContain("landscape or portrait");
    expect((await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, recipe: "spin" })).status).toBe(422);
    for (const other of [teen, child]) expect((await other.client.post("/api/plugins/video/actions/make", { prompt: BOAT })).status).toBe(404);
    expect(fake.submitted).toHaveLength(0);
  });
});

describe("Create is adult-only; Browse is unchanged", () => {
  const PAGES = ["create", "studio", "clips"];
  const appRow = async (client: TestClient) => ((await (await client.get("/api/apps")).json()) as Array<Record<string, any>>).find((row) => row.package === "video")!;
  test("the create group, the Create header mode and the three pages are gone below adult", async () => {
    const { adult, teen, child } = await household();
    const adultApp = await appRow(adult.client);
    expect(adultApp.sidebar.groups.map((g: { id: string }) => g.id)).toEqual(["play", "you", "create-make"]);
    const adultCreatePages = adultApp.sidebar.groups.filter((g: { id: string }) => g.id.startsWith("create")).flatMap((g: { pages: Array<{ page: string }> }) => g.pages.map((p) => p.page));
    for (const page of ["create", "edit"]) expect(adultCreatePages).toContain(page);
    // VF-IA-03: the top group is Home, Clips, All videos, then (adults) My clips and Unfinished; one "Watch" heading holds the five watching pages; the "coming soon" Discover group is gone (VF-STUBS-01).
    const adultGroups = adultApp.sidebar.groups as Array<{ id: string; title?: string; pages: Array<{ page: string }> }>;
    expect(adultGroups.find((g) => g.id === "play")!.pages.map((p) => p.page)).toEqual(["index", "clips-feed", "family-picks"]);
    expect(adultGroups.find((g) => g.id === "you")!.pages.map((p) => p.page)).toEqual(["library", "playlists", "watch-later", "liked", "history", "youtube", "youtube-home"]);
    // The five watching pages are tabs of Library now (design spec 1.3); no "Watch" heading.
    expect(adultGroups.find((g) => g.id === "you")!.title).toBe("You");
    expect(adultGroups.find((g) => g.id === "play-watch")).toBeUndefined();
    expect(adultGroups.find((g) => g.id === "play-discover")).toBeUndefined();
    expect(adultApp.header.modes.map((m: { id: string }) => m.id)).toEqual(["play", "create"]);
    for (const other of [teen, child]) {
      const row = await appRow(other.client);
      expect(row.sidebar.groups.map((g: { id: string }) => g.id)).toEqual(["play", "you"]);
      // A child sees Home, Clips, Library (tabs hold the watching lists) and the gated YouTube page (the approved list only); no Create pages. The list is exact on purpose.
      expect(row.sidebar.groups.flatMap((g: { pages: Array<{ page: string }> }) => g.pages.map((p) => p.page))).toEqual(["index", "clips-feed", "family-picks", "library", "playlists", "watch-later", "liked", "history", "youtube-home"]);
      expect(row.header.modes.map((m: { id: string }) => m.id)).toEqual(["play"]);
      // Every Create page, including the coming-soon rows, is adult-only: a teen and a child get 404.
      for (const page of [...PAGES, "from-picture", "talking-avatar", "animate", "film-maker", "templates", "trim", "captions", "voiceover", "drafts", "make-video", "creations"]) expect((await other.client.get(`/api/plugins/video/pages/${page}`)).status).toBe(404);
      expect((await other.client.get("/api/plugins/video/pages/index")).status).toBe(200);
    }
    for (const page of PAGES) expect((await adult.client.get(`/api/plugins/video/pages/${page}`)).status).toBe(200);
    // The three old pages are gone for adults too: a removed page is a plain 404, not an empty page.
    // VF-IA-01: From a picture and Animate are folded into Create; their pages are gone for adults too (the browser redirects their routes).
    for (const page of ["make-video", "creations", "from-picture", "animate"]) expect((await adult.client.get(`/api/plugins/video/pages/${page}`)).status).toBe(404);
  });
});

describe("V1b: look, length, voices, hint and Another take", () => {
  test("the chips come from the single lists", async () => {
    const { adult } = await household();
    const page = await (await adult.client.get("/api/plugins/video/pages/create")).json() as { body: Array<Record<string, any>> };
    const bar = page.body.at(-1) as any;
    const chip = (state: string) => bar.chips.find((c: { state: string }) => c.state === state);
    expect(chip("look").options.map((o: { value: string }) => o.value)).toEqual(VIDEO_LOOKS.map((l) => l.id));
    expect(chip("look").default).toBe("natural");
    expect(chip("voices").options.map((o: { value: string }) => o.value)).toEqual(VIDEO_VOICES.map((v) => v.id));
    expect(chip("voices").default).toBe("clean");
    expect(bar.submit.call.args.look).toBe("{look}");
    expect(videoLookFor("Classic cartoon")?.id).toBe("classic-cartoon");
    expect(withVideoLook("a dog", videoLookFor("natural"))).toBe("a dog");
    expect(withVideoLook("a dog", videoLookFor("anime"))).toStartWith("2D anime style");
    expect(withVideoVoices("a dog", videoVoicesFor("full"))).toBe("a dog");
    expect(withVideoVoices("a dog.", videoVoicesFor("clean"))).toBe("a dog. no laugh track, no music, only one character speaks at a time.");
  });

  test("a look goes before the words and clean voices after, on a Boost clip; the card keeps only what was typed", async () => {
    const { owner } = await household();
    fake.ltx25 = "ready";
    __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" }));
    const res = await owner.post("/api/videos/make", { prompt: BOAT, tier: "boost", seconds: 5, look: "classic-cartoon", voices: "clean", recipe: "dolly-in" });
    expect(res.status).toBe(200);
    const card = await res.json() as { items: Array<{ prompt: string }>; notice: string | null };
    expect(card.items[0]!.prompt).toBe(BOAT);
    expect(card.notice).toBeNull();
    const sent = String(fake.submitted[0]!.prompt);
    expect(sent).toStartWith(videoLookFor("classic-cartoon")!.wording);
    expect(sent).toContain(BOAT);
    expect(sent.indexOf(BOAT)).toBeLessThan(sent.indexOf(videoRecipeFor("dolly-in")!.wording));
    expect(sent).toEndWith("no laugh track, no music, only one character speaks at a time.");
    expect(fake.submitted[0]!.seconds).toBe(5);
    expect(typeof fake.submitted[0]!.seed).toBe("number");
  });

  // Since 534d4c229 an adult's Standard clip is made on the sound maker, which makes 10 seconds itself: nothing is shortened and there is no notice.
  test("a Standard 10 second request is made as asked, at the Standard size, with no notice", async () => {
    const { adult } = await household();
    fake.pollsToFinish = 1000;
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, tier: "standard", seconds: 10 });
    expect(res.status).toBe(200);
    const body = await res.json() as { notice: string | null };
    expect(body.notice).toBeNull();
    expect(fake.submitted[0]!.seconds).toBe(10);
    expect(fake.submitted[0]!.size).toBe(standardSize(false));
    const rows = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json() as Array<{ phase: string; seconds: number; tags: string[] }>;
    expect(rows[0]!.phase).toStartWith("You are next."); // the queue copy says who is first (468d2723e); the old "Waiting for its turn" line is for a held clip
    expect(rows[0]!.seconds).toBe(10);
    expect(rows[0]!.tags).toEqual(["Standard", "10 s"]);
  });

  // Boost still tops out at 5 seconds per piece, and a longer request is made as parts carrying on from each other (LONGTAKE-01), said in one plain line.
  test("a Boost 10 second request is made in two 5 second parts and says so, also on the making list", async () => {
    const { adult } = await household();
    fake.pollsToFinish = 1000;
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, tier: "boost", seconds: 10 });
    expect(res.status).toBe(200);
    const body = await res.json() as { notice: string; long_take: boolean };
    expect(body.notice).toBe("This is made in 2 parts of about 5 seconds, each carrying on from the one before, so it takes longer and the picture may drift a little.");
    expect(body.long_take).toBe(true);
    expect(body.notice).not.toContain("\u2014");
    // the first part is submitted after the answer returns (the take runs in the background), so wait for it
    for (let n = 0; n < 40 && fake.submitted.length === 0; n++) await new Promise((r) => setTimeout(r, 50));
    expect(fake.submitted[0]!.seconds).toBe(5);
    expect(fake.submitted[0]!.size).toBe(boostSize(false));
    // one job exists for the first part (kind generate), running once it is submitted
    expect(db.select().from((await import("@/db/schema")).videoJobs).all().map((row) => row.state)).toEqual(["running"]);
  });

  // The parts of a long take are background jobs, so the feed lists none of them; the stage shows the take itself, once, with its part word (found 2026-11-20).
  test("a long take being made is the stage's one row with its part word, and the feed and shelves do not list it twice", async () => {
    const { adult } = await household();
    fake.pollsToFinish = 1000;
    expect((await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, tier: "boost", seconds: 10 })).status).toBe(200);
    const stage = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "stage" })).json() as Array<Record<string, unknown>>;
    expect(stage).toHaveLength(1);
    expect(stage[0]).toMatchObject({ stage_state: "waiting", eyebrow: "Part 1 of 2", subtitle: "10 seconds, made in 2 parts", progress: 0 });
    expect(await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json()).toEqual([]);
    // Stopping it leaves the person a plain error row, never an empty stage, and Try again resumes it.
    const id = (stage[0] as { id: string }).id;
    await adult.client.post(`/api/videos/long/${id}/cancel`, {});
    let after: Array<Record<string, unknown>> = [];
    for (let n = 0; n < 40; n++) { after = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "stage" })).json() as typeof after; if (after[0]?.stage_state === "error") break; await new Promise((r) => setTimeout(r, 50)); }
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id, stage_state: "error", eyebrow: "Did not finish", prompt: BOAT, seconds: 10, tier: "boost" });
    expect(String(after[0]!.error_message)).toMatch(/^(Part 1 of 2 did not finish|This long take was stopped after 0 of 2 parts)\. Try again to carry on, or change the words\.$/); // our own words, never the engine's line
    expect((await adult.client.post("/api/plugins/video/actions/another", { id })).status).toBe(200); // resumed, so it is running again
    await adult.client.post(`/api/videos/long/${id}/cancel`, {}); // a take left running would refuse the next test's long take
  });
  test("an unknown look or voices choice is a plain 422", async () => {
    const { adult } = await household();
    expect((await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, look: "neon" })).status).toBe(422);
    expect((await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, voices: "loud" })).status).toBe(422);
    expect(fake.submitted).toHaveLength(0);
  });

  test("Another take on a conversation-less clip repeats the words and choices with a new job and seed; the route and the action both work", async () => {
    const { adult, teen } = await household();
    const actor = db.select().from(peopleTable).where(eq(peopleTable.displayName, "Marlow")).get()! as PersonRow;
    const first = await (await adult.client.post("/api/videos/make", { prompt: BOAT, orientation: "portrait", look: "anime", recipe: "handheld" })).json() as { id: string };
    // Not while it is still being made.
    expect((await adult.client.post(`/api/videos/jobs/${first.id}/another`, {})).status).toBe(404);
    await until(() => getVideoJobFor(actor, first.id)?.state === "done");
    const last = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json() as Array<{ id: string; prompt: string; status: string; orientation: string; look: string; camera: string }>;
    expect(last[0]).toMatchObject({ id: first.id, prompt: BOAT, status: "ready", orientation: "portrait", look: "anime", camera: "handheld" });
    const res = await adult.client.post(`/api/videos/jobs/${first.id}/another`, {});
    expect(res.status).toBe(200);
    const card = await res.json() as { id: string; conversation_id: string | null };
    expect(card.id).not.toBe(first.id);
    expect(card.conversation_id).toBeNull();
    expect(fake.submitted).toHaveLength(2);
    const [a, b] = fake.submitted as Array<Record<string, unknown>>;
    expect(b!.prompt).toBe(a!.prompt);
    expect(b!.size).toBe(standardSize(true));
    expect(String(b!.prompt)).toStartWith(videoLookFor("anime")!.wording);
    await until(() => getVideoJobFor(actor, card.id)?.state === "done");
    const viaAction = await adult.client.post("/api/plugins/video/actions/another", { id: card.id });
    expect(viaAction.status).toBe(200);
    expect(fake.submitted).toHaveLength(3);
    // Someone else's clip, a missing one and a teen are all refused; nothing more reaches the Stack.
    expect((await teen.client.post(`/api/videos/jobs/${first.id}/another`, {})).status).toBe(404);
    expect((await teen.client.post("/api/plugins/video/actions/another", { id: first.id })).status).toBe(404);
    expect((await adult.client.post("/api/plugins/video/actions/another", { id: "nope" })).status).toBe(404);
    expect(fake.submitted).toHaveLength(3);
  });

  test("adult-only refusals still hold: a child gets no look or voices wording and the make is refused", async () => {
    const { child, teen } = await household();
    for (const who of [child, teen]) {
      const res = await who.client.post("/api/videos/make", { prompt: BOAT, look: "film", voices: "clean" });
      expect(res.status).toBe(403);
    }
    expect(fake.submitted).toHaveLength(0);
  });
});

// VIDEO-CREATE-02 (U3): the Start frame (the Picture slot), the Camera cards and the per-person fill's loops.
describe("U3: Start frame", () => {
  beforeEach(() => { __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true })); });   // a start picture needs the Stack to report image_to_video; without it the person is told so (VF-WORDS-01), and these tests are about the start frame that is allowed
  const person = (name: string) => db.select().from(peopleTable).where(eq(peopleTable.displayName, name)).get()! as PersonRow;
  async function libraryPicture(owner: PersonRow, width = 64, height = 64, mediaType = "image/png"): Promise<{ id: string; png: Uint8Array }> {
    const png = new Uint8Array(await sharp({ create: { width, height, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer());
    const made = storeFile(owner, { conversationId: null, turnId: null, mediaType, bytes: png, provenance: "composer:upload", retention: "kept", deduplicate: false });
    if (!made.ok) throw new Error(`file: ${made.error}`);
    return { id: made.value.id, png };
  }
  const screened = () => { const seen = { calls: 0 }; __setAgeCheckRunnerForTests(async (images) => { seen.calls += images.length; return images.map(() => ({ ok: true as const, verdict: { people_count: 0, apparent_min_age_estimate: null, label: "none" as const, is_nude_or_sexual: false, confidence: 1 } })); }); return seen; };

  test("a Library picture the person owns starts the clip: the stored bytes go to the Stack as an uploaded picture, the picture's shape sets the size, and the input screen ran", async () => {
    const { adult } = await household();
    const { id, png } = await libraryPicture(person("Marlow"), 64, 128);
    const seen = screened();
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, orientation: "landscape", start_frame: id });
    expect(res.status).toBe(200);
    const job = getVideoJobFor(person("Marlow"), ((await res.json()) as { id: string }).id)!;
    expect(job.kind).toBe("animate");
    expect(job.request.source_file_id).toBe(id);
    expect(seen.calls).toBe(1);
    const sent = fake.submitted[0]!;
    expect(sent.image_source).toBe("uploaded");
    expect(Buffer.from(sent.image as string, "base64").equals(Buffer.from(png))).toBe(true);
    expect(sent.size).toBe(standardSize(true));
  });

  test("an empty slot leaves {start_frame} in place and means no picture: a text clip", async () => {
    const { adult } = await household();
    const seen = screened();
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, start_frame: "{start_frame}", camera: "{camera}" });
    expect(res.status).toBe(200);
    expect(fake.submitted[0]!.image).toBeUndefined();
    expect(seen.calls).toBe(0);
  });

  test("an unknown id, another person's file and a file that is not a picture are one plain 404 and nothing reaches the Stack", async () => {
    const { adult } = await household();
    const theirs = await libraryPicture(person("Sage"));
    const notPicture = storeFile(person("Marlow"), { conversationId: null, turnId: null, mediaType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10]), provenance: "composer:upload", retention: "kept", deduplicate: false });
    if (!notPicture.ok) throw new Error("pdf");
    const seen = screened();
    const lines = new Set<string>();
    for (const id of ["nope", theirs.id, notPicture.value.id]) {
      const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, start_frame: id });
      expect(res.status).toBe(404);
      lines.add(((await res.json()) as { error: string }).error);
    }
    expect([...lines]).toHaveLength(1);
    expect([...lines][0]).toContain("Library");
    expect(fake.submitted).toHaveLength(0);
    expect(seen.calls).toBe(0);
  });

  test("a teen and a child are refused before the picture is read or screened", async () => {
    const { teen, child } = await household();
    const mine = await libraryPicture(person("Nova"));
    const seen = screened();
    for (const who of [teen, child]) expect((await who.client.post("/api/videos/make", { prompt: BOAT, start_frame: mine.id })).status).toBe(403);
    expect(seen.calls).toBe(0);
    expect(fake.submitted).toHaveLength(0);
  });

  test("a picture the input screen refuses (a possible minor in a nude or sexual picture) is a plain 422 and nothing reaches the Stack", async () => {
    const { adult } = await household();
    const { id } = await libraryPicture(person("Marlow"));
    __setAgeCheckRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { people_count: 1, apparent_min_age_estimate: 12, label: "minor" as never, is_nude_or_sexual: true, confidence: 1 } })));
    const res = await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, start_frame: id });
    expect(res.status).toBe(422);
    expect(fake.submitted).toHaveLength(0);
  });

  test("Another take keeps the Start frame, and both the clip's file id and its job id name the source", async () => {
    const { adult } = await household();
    const actor = person("Marlow");
    const { id } = await libraryPicture(actor);
    screened();
    const first = await (await adult.client.post("/api/plugins/video/actions/make", { prompt: BOAT, start_frame: id })).json() as { id: string };
    await until(() => getVideoJobFor(actor, first.id)?.state === "done");
    const fileId = getVideoJobFor(actor, first.id)!.files[0]!.id;
    const res = await adult.client.post("/api/plugins/video/actions/another", { id: fileId });
    expect(res.status).toBe(200);
    expect(fake.submitted).toHaveLength(2);
    expect(fake.submitted[1]!.image_source).toBe("uploaded");
    // The feed row of the first clip keeps the Start frame as a chip with its thumbnail, and the Remix refill carries its id.
    const feed = await (await adult.client.post("/api/plugins/video/data/recipes", { scope: "feed" })).json() as Array<{ id: string; src: string | null; references: Array<{ label: string; thumb: string }>; start_frame: string }>;
    expect(feed).toHaveLength(2);
    const old = feed.find((row) => row.id === first.id)!;
    expect(old.src).toContain(fileId);
    expect(old.references).toEqual([{ label: "Start frame", thumb: `/api/files/${id}/thumb?w=320` }]);
    expect(old.start_frame).toBe(id);
  });
});

describe("U3: Camera and Look cards from the one lists, with their loops", () => {
  test("the served page puts the cards' loop paths on the options, from VIDEO_LOOKS and VIDEO_RECIPES, and lists no loop in the page JSON", async () => {
    const { adult } = await household();
    const page = await (await adult.client.get("/api/plugins/video/pages/create")).json() as { body: Array<Record<string, any>> };
    const bar = page.body.at(-1) as any;
    const chip = (state: string) => bar.chips.find((c: { state: string }) => c.state === state);
    expect(chip("look").variant).toBe("cards");
    const shipped = (loop: string) => existsSync(join(PACKAGES_DIR, "video", "assets", loop));
    expect(chip("look").options).toEqual(VIDEO_LOOKS.map((l) => ({ value: l.id, label: l.id === "natural" ? "Auto" : l.label, ...(shipped(l.loop) ? { media: l.loop } : {}) })));
    expect(chip("look").options.some((o: { media?: string }) => o.media)).toBe(true);
    expect(chip("camera").variant).toBe("cards");
    expect(chip("camera").default).toBe("none");
    expect(chip("camera").options).toEqual([{ value: "none", label: "Auto" }, ...VIDEO_RECIPES.map((r) => ({ value: r.id, label: r.label, ...(shipped(r.loop) ? { media: r.loop } : {}) }))]);
    expect(bar.references).toHaveLength(2);
    expect(bar.submit.call.args).toMatchObject({ camera: "{camera}", look: "{look}", start_frame: "{start_frame}" });
    const source = await Bun.file(join(PACKAGES_DIR, "video", "pages", "create.json")).text();
    expect(source).not.toContain(".mp4");
    expect(VIDEO_RECIPES).toHaveLength(8);
  });

  test("every loop that ships is small and served only to an adult; a card without its loop is a plain tile", async () => {
    const { adult, teen, child, owner } = await household();
    const loops = [...VIDEO_LOOKS, ...VIDEO_RECIPES].map((entry) => entry.loop);
    expect(new Set(loops).size).toBe(13);
    const present = loops.filter((loop) => existsSync(join(PACKAGES_DIR, "video", "assets", loop)));
    expect(present.length).toBeGreaterThan(0);
    for (const loop of present) {
      const file = join(PACKAGES_DIR, "video", "assets", loop);
      expect(statSync(file).size).toBeLessThan(300 * 1024);
      const res = await adult.client.get(`/api/plugins/video/assets/${loop}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("video/mp4");
      for (const other of [teen, child]) expect((await other.client.get(`/api/plugins/video/assets/${loop}`)).status).toBe(404);
    }
    expect((await owner.get(`/api/plugins/video/assets/${present[0]}`)).status).toBe(200);
  });
});
