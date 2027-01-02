import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __resetYouTubeRecordingsForTests, __setYouTubeRecordingFetchForTests } from "@/routes/youtubeLive";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { mediaSources, packageStatus } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";

beforeEach(() => { resetDb(); __resetYouTubeRecordingsForTests(); });
async function setup() {
  const owner = new TestClient(); await owner.post("/api/auth/setup", { displayName: "Household", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true); setHouseholdSettingValue("youtube.max_height", "720");
  const add = async (name: string, role: string) => { const created = await owner.post("/api/people", { displayName: name, role, secret: "0000" }); const id = (await created.json() as {id:string}).id; const client=new TestClient(); await client.post("/api/auth/verify-secret",{personId:id,secret:"0000"}); return client; };
  const other = await add("Other", "adult"); const child = await add("Child", "child");
  const p=(await owner.get("/api/auth/me")).json() as Promise<{id:string}>; const person=await p; const stamp={createdAt:new Date().toISOString(),hlc:nextHlc()};
  db.insert(mediaSources).values({id:"src-live-approved",kind:"link",scope:"person",ownerPersonId:person.id,label:"Fixture",url:"https://www.youtube.com/watch?v=aaaaaaaaaaa",createdAt:stamp.createdAt,hlc:stamp.hlc,provenance:`person:${person.id}`,visibleTo:JSON.stringify([person.id])}).run();
  return { owner, other, child };
}
/** A Stack that remembers the caller string, as the real one does. */
function fakeStack() {
  const calls: { path: string; body: string; range: string | null }[] = []; let caller = "";
  __setYouTubeRecordingFetchForTests((async (input: unknown, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input);
    calls.push({ path, body: String(init?.body ?? ""), range: new Headers(init?.headers).get("range") });
    if (path.endsWith("/recordings")) { caller = JSON.parse(String(init!.body)).caller; return Response.json({ recording: "rec-fixture" }, { status: 202 }); }
    if (path.endsWith("/file")) return new Response("abc", { status: 206, headers: { "content-range": "bytes 0-2/10" } });
    return Response.json({ id: "rec-fixture", state: "recording", caller });
  }) as unknown as typeof fetch);
  return calls;
}
test("only the starter or an admin can stop, and the height ceiling applies", async () => {
  const { owner, other } = await setup(); const calls = fakeStack();
  expect((await owner.post("/api/youtube/aaaaaaaaaaa/recording", { max_height: 2160 })).status).toBe(202);
  expect(JSON.parse(calls[0]!.body)).toMatchObject({ max_height: 720, audience: "adult" });
  expect((await other.post("/api/youtube/aaaaaaaaaaa/recording/rec-fixture/stop", {})).status).toBe(403);
  expect(calls.some((call) => call.path.endsWith("/stop"))).toBe(false);
  const status = await owner.get("/api/youtube/aaaaaaaaaaa/recording/rec-fixture");
  expect(await status.json()).not.toHaveProperty("caller");
  expect((await owner.post("/api/youtube/aaaaaaaaaaa/recording/rec-fixture/stop", {})).status).toBe(200);
});
test("the file is refused to others and a child, and passes a byte range to its owner", async () => {
  const { owner, other, child } = await setup(); const calls = fakeStack();
  await owner.post("/api/youtube/aaaaaaaaaaa/recording", { max_height: 720 });
  expect((await other.get("/api/youtube/aaaaaaaaaaa/recording/rec-fixture/file")).status).toBe(403);
  expect((await child.get("/api/youtube/aaaaaaaaaaa/recording/rec-fixture/file")).status).toBe(404);
  expect((await owner.get("/api/youtube/bbbbbbbbbbb/recording/rec-fixture/file")).status).toBe(404);
  expect(calls.some((call) => call.path.endsWith("/file"))).toBe(false);
  const file = await owner.request("/api/youtube/aaaaaaaaaaa/recording/rec-fixture/file", { headers: { Range: "bytes=0-2" } });
  expect(file.status).toBe(206);
  expect(file.headers.get("content-range")).toBe("bytes 0-2/10");
});
test("child gate and disabled YouTube refuse recording before Stack call; busy has clear guidance", async()=>{
  const {owner,child}=await setup(); let calls=0; __setYouTubeRecordingFetchForTests((async()=>{calls++;return new Response("busy",{status:429});}) as unknown as typeof fetch);
  expect((await child.post("/api/youtube/aaaaaaaaaaa/recording",{max_height:720})).status).toBe(404); expect(calls).toBe(0);
  setHouseholdSettingValue("youtube.enabled",false); expect((await owner.post("/api/youtube/aaaaaaaaaaa/recording",{max_height:720})).status).toBe(403); expect(calls).toBe(0);
  setHouseholdSettingValue("youtube.enabled",true); const busy=await owner.post("/api/youtube/aaaaaaaaaaa/recording",{max_height:720}); expect(busy.status).toBe(429); expect((await busy.json() as {error:string}).error).toContain("already running");
});
test("a person without the Video app is refused before the Stack is asked", async () => {
  const { owner } = await setup(); const calls = fakeStack();
  db.insert(packageStatus).values({ packageId: "video", status: "disabled", lastSmokeAt: null, smokeOk: false, smokeMessage: "fixture" }).run();
  expect((await owner.post("/api/youtube/aaaaaaaaaaa/recording", { max_height: 720 })).status).toBe(404);
  expect(calls).toHaveLength(0);
});
