import { afterEach, beforeEach, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { companionsRoutes } from "@/routes/companions";
import { __setPictureDraftCompletionForTests } from "@/lib/companionPictureDraft";
import { resetDb } from "../reset-db";

const app = new OpenAPIHono().route("/api/companions", companionsRoutes);
let token = "", childToken = "", teenToken = "", reply = "", calls = 0;
const good = () => JSON.stringify({ display_name: "Pip", tagline: "A bright little explorer", formality: "casual", complexity: "simple", engagement: "curious", filler_density: "frequent", palette: ["#112233", "#aabbcc", "#ff8800"] });
let png: Uint8Array;
beforeEach(async () => {
  resetDb(); reply = good(); calls = 0;
  png = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: "#336699" } }).png().toBuffer());
  __setPictureDraftCompletionForTests((async () => { calls += 1; return { ok: true, value: { text: reply } }; }) as never);
  const now = new Date().toISOString();
  for (const [id, role] of [["adult-1", "adult"], ["child-1", "child"], ["teen-1", "teen"]] as const) {
    db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
    const value = `token-${id}`;
    db.insert(sessions).values({ id: `session-${id}`, personId: id, tokenHash: createHash("sha256").update(value).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
    if (role === "adult") token = value; else if (role === "child") childToken = value; else teenToken = value;
  }
});
afterEach(() => __setPictureDraftCompletionForTests(undefined));
function send(bytes: Uint8Array | null, type = "image/png", session = token, size?: number) {
  const form = new FormData();
  if (bytes) form.set("image", new File([size ? new Uint8Array(size) : bytes], "pic", { type }));
  return app.request("http://localhost/api/companions/describe-picture", { method: "POST", headers: { cookie: `session=${session}` }, body: form });
}

test("a valid answer becomes an editable draft and nothing is saved", async () => {
  const res = await send(png);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ source: "model", draft: { display_name: "Pip", tagline: "A bright little explorer", formality: "casual", engagement: "curious", palette: ["#112233", "#AABBCC", "#FF8800"] } });
});

test("malformed JSON and bad fields fall back to the fixed draft", async () => {
  reply = "not json at all";
  expect(await (await send(png)).json()).toMatchObject({ source: "default", draft: { display_name: "New friend", formality: "neutral", palette: [] } });
  reply = JSON.stringify({ display_name: "Dr. Jane Smith", tagline: "see http://x.com", formality: "rude", complexity: "simple", engagement: "x", filler_density: "none", palette: ["red"] });
  expect(await (await send(png)).json()).toMatchObject({ source: "model", draft: { display_name: "New friend", tagline: "A thoughtful companion", formality: "neutral", complexity: "simple", palette: [] } });
});

test("oversize 413, wrong type 415, no file 400, child and teen 403 without a model call", async () => {
  expect((await send(png, "image/png", token, 21 * 1024 * 1024)).status).toBe(413);
  expect((await send(new TextEncoder().encode("hello world, not a picture"), "text/plain")).status).toBe(415);
  expect((await send(null)).status).toBe(400);
  expect((await send(png, "image/png", childToken)).status).toBe(403);
  expect((await send(png, "image/png", teenToken)).status).toBe(403);
  expect(calls).toBe(0);
});
