// HOME-06 photo half: "From a photo" reads a letter, label or timetable with the vision model into plain text, then runs the SAME
// draft path as typed words. Nothing is saved, the picture is held only for the request, and the photo-upload gate applies.
import { beforeEach, expect, test } from "bun:test";
import sharp from "sharp";
import { db } from "@/db";
import { scheduledTasks, attachments } from "@/db/schema";
import { __setRoutineCompleterForTests } from "@/lib/schedules/routineDraft";
import { __setRoutinePhotoReaderForTests, ambiguousDate, parsePhotoFacts, resolvePhotoDates } from "@/lib/schedules/routinePhoto";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

const TODAY = new Date("2026-12-23T10:00:00");
const entry = (over: Record<string, unknown> = {}) => ({ title: "Pack bag", message: "Pack your bag.", days: ["mon", "tue", "wed", "thu", "fri"], time: "07:15", person: null, kind: "reminder", date: null, ...over });
const facts = (over: Record<string, unknown> = {}) => ({ lines: ["Spring concert", "Bring a white shirt"], dates: [{ text: "14 Jan 2027", iso: "2027-01-14", ambiguous: false }], times: ["18:30"], ...over });
const reads = (value: unknown) => async () => (typeof value === "string" ? value : JSON.stringify(value));
const said = (value: unknown) => async () => ({ ok: true as const, text: JSON.stringify(value) });

let client: TestClient;
beforeEach(async () => {
  resetDb();
  __setRoutineCompleterForTests(null);
  __setRoutinePhotoReaderForTests(null);
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

async function photo(type = "image/png", size = 40): Promise<File> {
  const bytes = type === "image/png" ? new Uint8Array(await sharp({ create: { width: size, height: size, channels: 3, background: { r: 250, g: 250, b: 250 } } }).png().toBuffer()) : new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  return new File([bytes], "letter", { type });
}
async function send(who: TestClient, file: File): Promise<Response> {
  const form = new FormData();
  form.append("file", file);
  return who.postForm("/api/routines/draft-photo", form);
}

test("what the vision model returned is checked: bad shape is null, bad dates and times are dropped", () => {
  expect(parsePhotoFacts("nope")).toBeNull();
  expect(parsePhotoFacts({ lines: "x" })).toBeNull();
  const got = parsePhotoFacts({ lines: ["a", 5, "b"], dates: [{ text: "x", iso: "2027-02-30", ambiguous: false }, { text: "ok", iso: "2027-02-01", ambiguous: true }, "bad"], times: ["18:30", "25:00"] });
  expect(got).toEqual({ lines: ["a", "b"], dates: [{ text: "ok", iso: "2027-02-01", ambiguous: true }], times: ["18:30"] });
});

test("dates found map to rows: past dates are dropped with a warning, an ambiguous day and month is flagged", () => {
  expect(ambiguousDate("03/04/2027")).toBe(true);
  expect(ambiguousDate("13/04/2027")).toBe(false);
  expect(ambiguousDate("14 Jan 2027")).toBe(false);
  const resolved = resolvePhotoDates({ lines: [], times: [], dates: [{ text: "01/12/2026", iso: "2026-12-01", ambiguous: false }, { text: "03/04/2027", iso: "2027-04-03", ambiguous: false }, { text: "14 Jan 2027", iso: "2027-01-14", ambiguous: false }] }, TODAY);
  expect(resolved.future.map((d) => [d.iso, d.ambiguous])).toEqual([["2027-04-03", true], ["2027-01-14", false]]);
  expect(resolved.past).toEqual(["2026-12-01"]);
  expect(resolved.warnings.join(" ")).toMatch(/1 date.*past/i);
});

test("route: a photo becomes a draft through the same draft path, with caps, and saves nothing", async () => {
  let seen = "";
  __setRoutinePhotoReaderForTests(reads(facts()));
  __setRoutineCompleterForTests(async (messages) => { seen = JSON.stringify(messages); return { ok: true, text: JSON.stringify({ entries: Array.from({ length: 15 }, (_, i) => entry({ title: `T${i}`, date: i === 0 ? "2027-01-14" : null })) }) }; });
  const res = await send(client, await photo());
  expect(res.status).toBe(200);
  const body = await res.json() as { entries: Array<{ title: string; date?: string; days: string[] }>; warnings: string[] };
  expect(body.entries).toHaveLength(12);
  expect(body.warnings.join(" ")).toContain("12");
  expect(seen).toContain("Spring concert");
  expect(seen).toContain("2027-01-14");
  expect(body.entries[0]).toMatchObject({ date: "2027-01-14", days: ["thu"] });
  expect(db.select().from(scheduledTasks).all()).toHaveLength(0);
  expect(db.select().from(attachments).all()).toHaveLength(0);
});

test("route: a row for a past date is dropped, an ambiguous one is flagged check_date", async () => {
  __setRoutinePhotoReaderForTests(reads(facts({ dates: [{ text: "01/12/2026", iso: "2026-12-01", ambiguous: false }, { text: "03/04/2027", iso: "2027-04-03", ambiguous: false }] })));
  __setRoutineCompleterForTests(said({ entries: [entry({ title: "Old", date: "2026-12-01" }), entry({ title: "Trip", date: "2027-04-03" }), entry({ title: "Invented", date: "2027-09-09" })] }));
  const res = await send(client, await photo());
  const body = await res.json() as { entries: Array<{ title: string; date?: string; check_date?: boolean }>; warnings: string[] };
  expect(body.entries.map((e) => e.title)).toEqual(["Trip", "Invented"]);
  expect(body.entries[0]).toMatchObject({ date: "2027-04-03", check_date: true });
  expect(body.entries[1]!.date).toBeUndefined();
  expect(body.warnings.join(" ")).toMatch(/past/i);
});

test("route: malformed vision output gives plain words, 502, and creates nothing", async () => {
  __setRoutinePhotoReaderForTests(reads("not json at all"));
  const res = await send(client, await photo());
  expect(res.status).toBe(502);
  expect(((await res.json()) as { error: string }).error).toMatch(/nothing was saved/i);
  __setRoutinePhotoReaderForTests(async () => null);
  expect((await send(client, await photo())).status).toBe(503);
  expect(db.select().from(scheduledTasks).all()).toHaveLength(0);
});

test("route: oversize is 413, wrong type is 415, signed out is 401", async () => {
  __setRoutinePhotoReaderForTests(reads(facts()));
  __setRoutineCompleterForTests(said({ entries: [entry()] }));
  expect((await send(client, new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }))).status).toBe(413);
  expect((await send(client, await photo("text/plain"))).status).toBe(415);
  expect((await send(new TestClient(), await photo())).status).toBe(401);
});

test("route: photo uploads off is the chat refusal (403), and a child gets 403 too", async () => {
  __setRoutinePhotoReaderForTests(reads(facts()));
  __setRoutineCompleterForTests(said({ entries: [entry()] }));
  const off = await client.request("/api/settings", { method: "PUT", body: { scope: "person:" + (await (await client.get("/api/auth/me")).json() as { id: string }).id, key: "chat.photo_uploads", value: false } });
  expect(off.status).toBeLessThan(300);
  const refused = await send(client, await photo());
  expect(refused.status).toBe(403);
  expect(((await refused.json()) as { error: string }).error).toBe("That one isn't available here. Try something else.");
  const made = await client.post("/api/people", { displayName: "Nova", role: "child" });
  const { id } = await made.json() as { id: string };
  const kid = new TestClient();
  await kid.post("/api/auth/select", { personId: id });
  expect((await send(kid, await photo())).status).toBe(403);
  expect(db.select().from(scheduledTasks).all()).toHaveLength(0);
});
