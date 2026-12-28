import { afterEach, expect, test } from "bun:test";
import { api, ApiError, requestJson } from "@/lib/api";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("cancelTurn always sends a JSON body, with heard_chars only when given", async () => {
  const requests: RequestInit[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(init ?? {});
    return new Response(JSON.stringify({ cancelled: true }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  await api.cancelTurn("turn-without-length");
  await api.cancelTurn("turn-with-length", 37);

  // An empty body was refused by the route (400 Malformed JSON), so Stop never reached the turn.
  expect(requests[0]?.body).toBe("{}");
  expect(requests[1]?.body).toBe(JSON.stringify({ heard_chars: 37 }));
});

test("searchWebResults asks the Web tab's own route with the query encoded, and returns rows and the reason as sent", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ results: [], note: "Web search is off for this household." }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const answer = await api.searchWebResults("how to brew tea");

  expect(urls).toEqual(["/api/search/web-results?q=how%20to%20brew%20tea"]);
  expect(answer).toEqual({ results: [], note: "Web search is off for this household." });
});

test("requestJson returns the same 401 ApiError path as request", async () => {
  globalThis.fetch = (async () => Response.json({ error: "Sign in again" }, { status: 401 })) as unknown as typeof fetch;
  let error: unknown;
  try {
    await requestJson("/api/test");
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 401, message: "Sign in again" });
});

test("request throws bad_response on a 200 HTML body", async () => {
  globalThis.fetch = (async () => new Response("<html>Sign in to the network</html>", { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
  let error: unknown;
  try { await requestJson("/api/x"); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 200, code: "bad_response" });
  expect((error as Error).message).toContain("Reload");
  expect((error as Error).message).not.toContain("html");
});

test("request throws bad_response on an empty 200 GET", async () => {
  globalThis.fetch = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
  let error: unknown;
  try { await requestJson("/api/x"); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 200, code: "bad_response" });
});

test("request accepts an empty 204 DELETE and an empty 200 POST", async () => {
  globalThis.fetch = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
  await expect(requestJson("/api/x", { method: "DELETE" })).resolves.toEqual({});
  globalThis.fetch = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
  await expect(requestJson("/api/x", { method: "POST" })).resolves.toEqual({});
});

test("request accepts an empty 202", async () => {
  globalThis.fetch = (async () => new Response(null, { status: 202 })) as unknown as typeof fetch;
  await expect(requestJson("/api/x")).resolves.toEqual({});
});

test("request keeps the error message of a non-JSON 502", async () => {
  globalThis.fetch = (async () => new Response("Bad Gateway", { status: 502, statusText: "Bad Gateway" })) as unknown as typeof fetch;
  let error: unknown;
  try { await requestJson("/api/x"); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 502, message: "Bad Gateway" });
});

test("request returns JSON null and arrays untouched", async () => {
  globalThis.fetch = (async () => Response.json(null)) as unknown as typeof fetch;
  const nullResult: unknown = await requestJson("/api/x");
  expect(nullResult).toBeNull();
  globalThis.fetch = (async () => Response.json([1, 2])) as unknown as typeof fetch;
  const arrayResult: unknown = await requestJson("/api/x");
  expect(arrayResult).toEqual([1, 2]);
});

test("findRobot posts find_me with optional seconds", async () => {
  const requests: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return Response.json({ id: "command-1" });
  }) as typeof fetch;
  await api.findRobot("robot/1", 8);
  expect(requests).toEqual([{ url: "/api/devices/robot%2F1/commands", body: { kind: "find_me", seconds: 8 } }]);
});

test("robotWifi posts add and forget to the dedicated Wi-Fi route", async () => {
  const requests: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return Response.json({ sent: true });
  }) as typeof fetch;
  await api.robotWifi("robot/1", { action: "add", ssid: "Home", password: "Not a real credential" });
  await api.robotWifi("robot/1", { action: "forget", ssid: "Guest" });
  expect(requests).toEqual([
    { url: "/api/devices/robot%2F1/wifi", body: { action: "add", ssid: "Home", password: "Not a real credential" } },
    { url: "/api/devices/robot%2F1/wifi", body: { action: "forget", ssid: "Guest" } },
  ]);
});

test("a caller's lowercase content-type does not double the JSON header (the server answered 415 and Apply on AI and models did nothing)", async () => {
  let sent: Headers | null = null;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent = new Headers(init?.headers);
    return new Response("{}", { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await requestJson("/api/ai/choices/stems", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  expect(sent!.get("content-type")).toBe("application/json");
});
