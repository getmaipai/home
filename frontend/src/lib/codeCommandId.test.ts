import { afterEach, expect, mock, test } from "bun:test";
import { request } from "@/lib/api";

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
