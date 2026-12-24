import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { companionsRoutes } from "@/routes/companions";
import { __resetImageToolsWarmupForTests, IMAGE_WARM_MIN_GAP_MS } from "@/lib/imaging/warmup";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono();
app.route("/api/companions", companionsRoutes);
const now = new Date().toISOString();
let forms: FormData[] = [];
let talks: FormData[] = [];
let failTalk = false;
let fail = false;

function signIn(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const warm = (token: string | null, body?: string) => app.request("http://localhost/api/companions/warmup", { method: "POST", headers: token ? { cookie: `session=${token}`, "content-type": "application/json" } : {}, ...(body ? { body } : {}) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("image tools warm-up", () => {
  let adult: string, child: string;
  beforeEach(() => {
    resetDb(); forms = []; talks = []; fail = false; failTalk = false; __resetImageToolsWarmupForTests();
    adult = signIn("adult-1", "adult"); child = signIn("child-1", "child");
    __setStackClientForTests({ imageEdit: async (form: FormData) => { forms.push(form); if (fail) throw new Error("stack down"); return { kind: "done", job: "j", item: {} }; }, talkFrames: async (form: FormData) => { talks.push(form); if (failTalk) throw new Error("face worker down"); return { kind: "done", body: {} }; } } as never);
  });
  afterEach(() => { __resetStackEngineForTests(); __resetImageToolsWarmupForTests(); });

  test("needs a signed-in person", async () => {
    expect((await warm(null)).status).toBe(401);
    await settle();
    expect(forms.length).toBe(0);
  });

  test("the first call fires one find_people on the Stack, the second within 10 minutes does not", async () => {
    expect((await warm(adult)).status).toBe(200);
    await settle();
    expect(forms.length).toBe(1);
    expect(forms[0]!.get("operation")).toBe("find_people");
    expect(talks.length).toBe(1);
    expect((await warm(adult)).status).toBe(200);
    expect((await warm(child)).status).toBe(200);
    await settle();
    expect(forms.length).toBe(1);
    expect(talks.length).toBe(1);
  });

  test("after the gap a new call fires again", async () => {
    const { warmImageTools } = await import("@/lib/imaging/warmup");
    const t = Date.now();
    expect(await warmImageTools(t)).toBe("fired");
    expect(await warmImageTools(t + IMAGE_WARM_MIN_GAP_MS - 1)).toBe("skipped");
    expect(await warmImageTools(t + IMAGE_WARM_MIN_GAP_MS)).toBe("fired");
    expect(forms.length).toBe(2);
    expect(talks.length).toBe(2);
  });

  test("a failing Stack still answers ok and never throws", async () => {
    fail = true;
    const res = await warm(adult);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    await settle();
    expect(forms.length).toBe(1);
  });

  test("nothing from the client is used and the image is a synthetic 64 by 64 flat picture", async () => {
    await warm(adult, JSON.stringify({ image: "AAAA", name: "Sage" }));
    await settle();
    const file = forms[0]!.get("image") as File;
    const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([64, 64]);
    const stats = await sharp(Buffer.from(await file.arrayBuffer())).stats();
    expect(stats.channels.every((ch) => ch.min === ch.max)).toBe(true);
    expect(meta.exif).toBeUndefined();
    expect([...forms[0]!.keys()].sort()).toEqual(["image", "operation", "timeout_ms"]);
  });

  test("one failing op does not stop the other", async () => {
    fail = true;
    await warm(adult);
    await settle();
    expect(forms.length).toBe(1);
    expect(talks.length).toBe(1);
    __resetImageToolsWarmupForTests();
    fail = false; failTalk = true;
    expect((await warm(adult)).status).toBe(200);
    await settle();
    expect(forms.length).toBe(2);
    expect(talks.length).toBe(2);
  });

  test("the face call carries only the synthetic picture, one frame and a time limit", async () => {
    await warm(adult, JSON.stringify({ image: "AAAA" }));
    await settle();
    expect([...talks[0]!.keys()].sort()).toEqual(["image", "lip", "timeout_ms"]);
    expect(talks[0]!.get("lip")).toBe("0");
    const meta = await sharp(Buffer.from(await (talks[0]!.get("image") as File).arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([64, 64]);
  });
});
