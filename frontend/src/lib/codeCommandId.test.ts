import { afterEach, expect, mock, setSystemTime, test } from "bun:test";
import { request } from "@/lib/api";
import { commandTicket } from "@/lib/codeCommandId";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const idOf = (init?: RequestInit) => new Headers(init?.headers).get("x-command-id");
function record(fail: () => boolean) {
  const ids: (string | null)[] = [];
  globalThis.fetch = mock((_path: RequestInfo | URL, init?: RequestInit) => { ids.push(idOf(init)); return fail() ? Promise.reject(new TypeError("offline")) : Promise.resolve(new Response('{"ok":true}')); }) as never;
  return ids;
}
const send = (text: string) => request("/api/code/sessions/csess-abc123/messages", { method: "POST", body: JSON.stringify({ text }) });

test("a resend after no answer carries the same command id; an answered command does not lend it on", async () => {
  let down = true; const ids = record(() => down);
  await send("go").catch(() => undefined);
  down = false;
  await send("go"); await send("go");
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]!);
  expect(ids[2]).not.toBe(ids[0]!);
});

test("a different command gets its own id, and reads and other addresses get none", async () => {
  let down = true; const ids = record(() => down);
  await send("one").catch(() => undefined);
  down = false;
  await send("two"); await request("/api/code/sessions"); await request("/api/other", { method: "POST" });
  expect(ids[1]).not.toBe(ids[0]!);
  expect(ids.slice(2)).toEqual([null, null]);
});

test("the command keeps its JSON content type next to the id", async () => {
  let seen = new Headers();
  globalThis.fetch = mock((_path: RequestInfo | URL, init?: RequestInit) => { seen = new Headers(init?.headers); return Promise.resolve(new Response('{"ok":true}')); }) as never;
  await send("typed");
  expect(seen.get("content-type")).toBe("application/json");
  expect(seen.get("x-command-id")).toBeTruthy();
});

test("an answer that says the command is still running keeps the id; any other 409 does not", async () => {
  const ids: (string | null)[] = []; let pending = true;
  globalThis.fetch = mock((_path: RequestInfo | URL, init?: RequestInit) => { ids.push(idOf(init)); return Promise.resolve(new Response('{"error":"busy"}', { status: 409, headers: pending ? { "x-command-pending": "1" } : {} })); }) as never;
  await send("slow").catch(() => undefined);
  pending = false;
  await send("slow").catch(() => undefined);
  await send("slow").catch(() => undefined);
  expect(ids[1]).toBe(ids[0]!);
  expect(ids[2]).not.toBe(ids[1]!);
});

test("an unanswered id expires after a few minutes, even when it keeps failing", async () => {
  const path = "/api/code/sessions/csess-abc123/stop";
  const take = () => commandTicket(path, { method: "POST" })!;
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const first = take(); first.lost();
  setSystemTime(new Date("2026-01-01T00:02:00Z"));
  const second = take(); second.lost();
  expect(second.headers["x-command-id"]).toBe(first.headers["x-command-id"]!);
  setSystemTime(new Date("2026-01-01T00:06:00Z"));
  expect(take().headers["x-command-id"]).not.toBe(first.headers["x-command-id"]!);
  setSystemTime();
});

test("two uploads that differ in any field or file do not share an id", () => {
  const upload = (dir: string, names: string[]) => { const form = new FormData(); form.set("dir", dir); for (const n of names) form.append("file", new File(["x"], n, { lastModified: 1 })); return commandTicket("/api/code/sessions/csess-abc123/upload", { method: "POST", body: form })!; };
  const first = upload("a", ["one.txt"]); first.lost();
  expect(upload("b", ["one.txt"]).headers["x-command-id"]).not.toBe(first.headers["x-command-id"]!);
  expect(upload("a", ["one.txt", "two.txt"]).headers["x-command-id"]).not.toBe(first.headers["x-command-id"]!);
  expect(upload("a", ["one.txt"]).headers["x-command-id"]).toBe(first.headers["x-command-id"]!);
});
