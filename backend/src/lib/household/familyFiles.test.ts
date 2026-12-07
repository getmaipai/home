// HL-06: family_files against a fake WebDAV server: per-person folder, exclusion list, text and PDF reads, taint, limits.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FILES_ALWAYS_EXCLUDED, FILES_QUERY_BUDGET, __setFilesDepsForTests, familyFilesAllowed, familyFilesTool, familyFilesToolSpec, folderSegments, isExcluded, runFamilyFilesTool } from "./familyFiles";

type Seen = { url: string; method: string; headers: Headers; body: string | null };
let seen: Seen[] = [];
let files: Record<string, { status?: number; body: string | Uint8Array }> = {};
let settings: Record<string, unknown> = {};
let people: Record<string, Record<string, string>> = {};
const audits: { decision: string; action: string }[] = [];

const entry = (href: string, folder: boolean, size?: number) =>
  `<d:response><d:href>${encodeURI(href)}</d:href><d:propstat><d:prop><d:resourcetype>${folder ? "<d:collection/>" : ""}</d:resourcetype>${size === undefined ? "" : `<d:getcontentlength>${size}</d:getcontentlength>`}<d:getlastmodified>Mon, 01 Dec 2026 10:00:00 GMT</d:getlastmodified></d:prop></d:propstat></d:response>`;
const multistatus = (...items: string[]) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${items.join("")}</d:multistatus>`;

const fakeFetch = async (input: string, init: RequestInit): Promise<Response> => {
  const path = decodeURIComponent(input.replace(/^http:\/\/[^/]+/, ""));
  const method = String(init.method ?? "GET");
  seen.push({ url: input, method, headers: new Headers(init.headers), body: typeof init.body === "string" ? init.body : null });
  const hit = files[`${method} ${path}`];
  return hit === undefined ? new Response("", { status: 404 }) : new Response(hit.body as ConstructorParameters<typeof Response>[0], { status: hit.status ?? (method === "PROPFIND" ? 207 : 200) });
};
const gate = (id = "p1", extra: object = {}) => ({ actor: { id, role: "adult" }, band: "adult", surfaceClass: "written", spoken: false, bare: false, ...extra }) as never;
const run = (args: Record<string, unknown>, runObject: object = {}, id = "p1") => runFamilyFilesTool({ actor: { id, role: "adult" }, band: "adult", args, callId: "c1", run: runObject, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => {
  seen = []; files = {}; audits.length = 0;
  settings = { "household.family_files.url": "http://192.168.1.24:5005" };
  people = { p1: { "person.family_files.login": "marlow:pa55word", "person.family_files.folder": "/homes/marlow/Documents", "person.family_files.exclude": "taxes-private" } };
  __setFilesDepsForTests({ fetch: fakeFetch, setting: (key) => settings[key], personSetting: (id, key) => people[id]?.[key], audit: (row) => { audits.push({ decision: row.decision, action: row.action }); } });
  files["PROPFIND /homes/marlow/Documents/"] = { body: multistatus(
    entry("/homes/marlow/Documents/", true),
    entry("/homes/marlow/Documents/Taxes/", true),
    entry("/homes/marlow/Documents/notes.txt", false, 120),
    entry("/homes/marlow/Documents/Passwords.kdbx", false, 4000),
    entry("/homes/marlow/Documents/taxes-private/", true),
    entry("/homes/marlow/Documents/report.pdf", false, 52_000),
    entry("/homes/marlow/Documents/photo.jpg", false, 3_000_000),
  ) };
});
afterEach(() => __setFilesDepsForTests(null));

describe("folder and exclusion rules", () => {
  test("the folder is clean segments; anything that climbs, escapes or hides a control character is refused", () => {
    expect(folderSegments("/homes/marlow/Documents/")).toEqual(["homes", "marlow", "Documents"]);
    for (const bad of ["../etc", "/a/../b", "a\\b", "a%2e%2e/b", "a\u0000b"]) expect(folderSegments(bad)).toBeNull();
  });
  test("built-in words and the person's own words match any path segment, case-insensitively", () => {
    expect(FILES_ALWAYS_EXCLUDED).toContain("password");
    expect(isExcluded(["Passwords.kdbx"], "")).toBe(true);
    expect(isExcluded(["Taxes", "My_SECRET_plan.txt"], "")).toBe(true);
    expect(isExcluded(["Taxes", "2025.pdf"], "")).toBe(false);
    expect(isExcluded(["Taxes", "2025.pdf"], "taxes, gift list")).toBe(true);
    expect(isExcluded(["notes.txt"], "\n")).toBe(false);
  });
});

describe("offer gate", () => {
  test("needs the server address, this person's sign-in as name:password, and a valid folder", () => {
    expect(familyFilesAllowed(gate())).toBe(true);
    expect(familyFilesAllowed(gate("nobody"))).toBe(false);
    people.p1!["person.family_files.login"] = "no-colon";
    expect(familyFilesAllowed(gate())).toBe(false);
    people.p1!["person.family_files.login"] = "marlow:pa55word";
    people.p1!["person.family_files.folder"] = "/../other";
    expect(familyFilesAllowed(gate())).toBe(false);
    people.p1!["person.family_files.folder"] = "/";
    expect(familyFilesAllowed(gate())).toBe(false);
  });
  test("a public or hostname address, a spoken turn and a guest never get it", () => {
    people.p1!["person.family_files.folder"] = "/homes/marlow/Documents";
    for (const url of ["https://drive.example.com", "http://nas.local:5005", "http://203.0.113.1:5005", ""]) { settings["household.family_files.url"] = url; expect(familyFilesAllowed(gate())).toBe(false); }
    settings["household.family_files.url"] = "http://192.168.1.24:5005";
    expect(familyFilesAllowed(gate("p1", { spoken: true }))).toBe(false);
    expect(familyFilesAllowed({ ...(gate() as object), actor: { id: "p1", role: "guest" } } as never)).toBe(false);
  });
});

describe("list", () => {
  test("lists one level with the person's own sign-in, folders first, skipping excluded names and saying how many", async () => {
    const result = await run({ action: "list" });
    expect(text(result)).toBe("f1 Taxes/\nf2 notes.txt (120 B)\nf3 photo.jpg (2930 KB)\nf4 report.pdf (51 KB)\n(2 hidden by your skip list)");
    const call = seen[0]!;
    expect(call.method).toBe("PROPFIND");
    expect(call.headers.get("depth")).toBe("1");
    expect(call.headers.get("authorization")).toBe(`Basic ${Buffer.from("marlow:pa55word").toString("base64")}`);
    expect(call.url).toBe("http://192.168.1.24:5005/homes/marlow/Documents/");
    expect((result.outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
    expect(JSON.stringify(result.outcome)).not.toContain("pa55word");
  });
  test("a path inside the folder is listed; one that climbs out, or names an excluded folder, is refused with no network call", async () => {
    files["PROPFIND /homes/marlow/Documents/Taxes/"] = { body: multistatus(entry("/homes/marlow/Documents/Taxes/", true), entry("/homes/marlow/Documents/Taxes/2025.pdf", false, 900)) };
    expect(text(await run({ action: "list", path: "Taxes" }))).toBe("f1 2025.pdf (900 B)");
    const before = seen.length;
    for (const path of ["../Other", "Taxes/../../x", "a%2e%2e/b", "back\\slash"]) expect((await run({ action: "list", path })).outcome.status).toBe("rejected");
    expect((await run({ action: "list", path: "taxes-private" })).outcome.status).toBe("rejected");
    expect((await run({ action: "list", path: "Passwords.kdbx" })).outcome.status).toBe("rejected");
    expect(seen.length).toBe(before);
  });
  test("a wrong sign-in is reported without the password", async () => {
    files["PROPFIND /homes/marlow/Documents/"] = { status: 401, body: "" };
    const result = await run({ action: "list" });
    expect(result.outcome.status).toBe("failed");
    expect(text(result)).toBe("I could not read the file server. Check your sign-in in Settings.");
  });
});

describe("read", () => {
  test("reads a text file by id, redacted and fenced as data, with both taint bits", async () => {
    files["GET /homes/marlow/Documents/notes.txt"] = { body: "Dinner plan. Details at https://evil.example.net/x?q=1 thanks" };
    const runObject = {};
    await run({ action: "list" }, runObject);
    const result = await run({ action: "read", id: "f2" }, runObject);
    expect(result.outcome.status).toBe("succeeded");
    expect(text(result)).toContain("notes.txt");
    expect(text(result)).toContain("Dinner plan.");
    expect(text(result)).not.toContain("evil.example.net/x");
    expect(text(result)).toContain("[L1 evil.example.net]");
    expect(text(result)).toMatch(/[0-9a-f]{16}/);
    expect((result.outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
  });
  test("a PDF goes through the bounded extractor and is capped like a mail attachment", async () => {
    files["GET /homes/marlow/Documents/report.pdf"] = { body: new Uint8Array([37, 80, 68, 70]) };
    __setFilesDepsForTests({ fetch: fakeFetch, setting: (key) => settings[key], personSetting: (id, key) => people[id]?.[key], audit: () => {}, extract: async () => "x".repeat(9000) });
    const runObject = {};
    await run({ action: "list" }, runObject);
    const result = await run({ action: "read", id: "f4" }, runObject);
    expect(text(result)).toContain("report.pdf (first part only)");
    expect(text(result).length).toBeLessThan(6400);
  });
  test("a picture or other type, an unknown id and another run's id are refused", async () => {
    const runObject = {};
    await run({ action: "list" }, runObject);
    expect(text(await run({ action: "read", id: "f3" }, runObject))).toBe("I can read text and PDF files only.");
    expect((await run({ action: "read", id: "f9" }, runObject)).outcome.status).toBe("rejected");
    expect((await run({ action: "read", id: "f2" }, {})).outcome.status).toBe("rejected");
    expect((await run({ action: "read" }, runObject)).outcome.status).toBe("rejected");
  });
  test("an excluded file cannot be read by path even if the model names it", async () => {
    files["GET /homes/marlow/Documents/Passwords.kdbx"] = { body: "secret" };
    expect((await run({ action: "read", path: "Passwords.kdbx" })).outcome.status).toBe("rejected");
    expect(seen.some((call) => call.method === "GET")).toBe(false);
  });
});

describe("limits and spec", () => {
  test(`only ${FILES_QUERY_BUDGET} calls per run`, async () => {
    const runObject = {};
    for (let i = 0; i < FILES_QUERY_BUDGET; i += 1) expect((await run({ action: "list" }, runObject)).outcome.status).toBe("succeeded");
    expect((await run({ action: "list" }, runObject)).outcome.status).toBe("failed");
  });
  test("two read actions, strict arguments, nothing that writes", async () => {
    expect(familyFilesTool.actions).toEqual(["list", "read"]);
    expect(familyFilesTool.readActions).toEqual(familyFilesTool.actions);
    expect(Object.keys((familyFilesToolSpec().args as { properties: object }).properties)).toEqual(["action", "path", "id"]);
    expect((await run({ action: "delete" })).outcome.status).toBe("rejected");
    expect((await run({ action: "list", extra: 1 })).outcome.status).toBe("rejected");
  });
});
