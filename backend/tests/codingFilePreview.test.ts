// Code file panel: pictures, PDF and HTML are shown from bytes an agent wrote, so every one is held to the folder guard, a closed type list and a size cap.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { setHouseholdSettingValue } from "@/lib/settings";
import { sessionPreview, stillPage } from "@/lib/codingFilePreview";
import { sessionDownload, sessionFile } from "@/lib/codingWorkspaceView";
import { __setWorkspaceReadHooksForTests } from "@/lib/workspaceFs";
import { TestClient } from "./client";
import { ENV, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let base = "";
let actor: typeof people.$inferSelect; let ws = ""; let id = "";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
beforeEach(async () => {
  rig = startRig(); client = new TestClient(); base = mkdtempSync(join(tmpdir(), "code-prev-")); __setWorkspaceRootForTests(join(base, "coding"));
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  id = ((await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV })).json()) as { id: string }).id;
  ws = codingWorkspace(actor.id, id); mkdirSync(ws, { recursive: true });
});
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); rmSync(base, { recursive: true, force: true }); });

const url = (path: string, session = id) => `/api/code/sessions/${session}/file/preview?path=${encodeURIComponent(path)}`;
const put = (name: string, body: string | Buffer) => writeFileSync(join(ws, name), body);

describe("preview bytes", () => {
  test("pictures and PDF go out with the listed type, never sniffed, sandboxed and uncached", async () => {
    const files: [string, Buffer, string][] = [
      ["a.png", PNG, "image/png"], ["a.JPG", Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"], ["a.gif", Buffer.from("GIF89a\0\0"), "image/gif"],
      ["a.webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 "), "image/webp"], ["a.pdf", Buffer.from("%PDF-1.7\n"), "application/pdf"],
    ];
    for (const [name, body, type] of files) {
      put(name, body);
      const res = await client.get(url(name));
      expect([name, res.status, res.headers.get("content-type")]).toEqual([name, 200, type]);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(body.equals(Buffer.from(await res.arrayBuffer()))).toBe(true);
    }
  });
  test("a name off the list, or bytes that do not match the name, is refused", async () => {
    put("a.svg", "<svg onload='x()'/>"); put("a.exe", PNG); put("lie.png", "<script>x()</script>"); put("lie.pdf", PNG); put("bin.html", Buffer.from([0, 1, 2]));
    for (const name of ["a.svg", "a.exe", "lie.png", "lie.pdf", "bin.html"]) expect([name, (await client.get(url(name))).status]).toEqual([name, 400]);
  });
  test("over the size cap is refused", async () => {
    put("big.png", Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)])); put("big.html", "x".repeat(1024 * 1024 + 1));
    for (const name of ["big.png", "big.html"]) expect([name, (await client.get(url(name))).status]).toEqual([name, 400]);
  });
  test("paths that leave the folder, links and .git are refused", async () => {
    mkdirSync(join(base, "outside")); writeFileSync(join(base, "outside", "x.png"), PNG);
    symlinkSync(join(base, "outside", "x.png"), join(ws, "link.png")); symlinkSync(join(base, "outside"), join(ws, "away"));
    mkdirSync(join(ws, ".git")); put(".git/x.png", PNG); symlinkSync(join(ws, ".git"), join(ws, "records"));
    for (const path of ["../../x.png", join(base, "outside", "x.png"), "link.png", "away/x.png", ".git/x.png", ".GIT/x.png", "records/x.png"]) {
      expect([path, (await client.get(url(path))).status]).toEqual([path, 400]);
    }
  });
  test("signed out, another session, a child without Coding and Coding off are refused", async () => {
    put("a.png", PNG);
    expect((await new TestClient().get(url("a.png"))).status).toBe(401);
    expect((await client.get(url("a.png", "csess-nothere"))).status).toBe(404);
    await expect(sessionPreview(person("child"), id, "a.png")).rejects.toThrow("not allowed");
    setHouseholdSettingValue("coding.enabled", false);
    expect((await client.get(url("a.png"))).status).toBe(403);
  });
  test("HTML goes out as text with no script, frame, link address or refresh, its own policy, and credentials removed", async () => {
    put("page.html", `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://example.com"><base href="https://example.com/"><link rel="preconnect" href="https://example.com"><style>p{color:red}</style></head>
<body onload="x()"><p>Hello</p><noscript><a HREF="https://example.com/n">n</a></noscript><A HREF="https://example.com/u">U</A><a href="https://example.com/?q=1" ping="https://example.com/p">go</a><svg><a xlink:href="javascript:x()"><script>x()</script></a></svg><script src="e.js"></script><iframe srcdoc="<script>x()</script>"></iframe><object data="x"></object><form action="https://example.com"><button formaction="https://example.com">s</button></form>
key maipai_${"a1B2".repeat(6)}</body></html>`);
    const res = await client.get(url("page.html"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const text = await res.text();
    expect(text).toContain("<p>Hello</p>");
    expect(text).toContain("p{color:red}");
    expect(text).toContain("default-src 'none'");
    for (const bad of ["<script", "<iframe", "<object", "<base", "<link", "refresh", "href=", "ping=", "action=", "onload", "srcdoc", "maipai_a1B2"]) expect([bad, text.toLowerCase().includes(bad.toLowerCase())]).toEqual([bad, false]);
  });
  test("a page that would hold the cleaner for too long is given up on, and the hub keeps answering", async () => {
    const slow = `<p ${Array.from({ length: 150_000 }, (_, at) => `a${at.toString(36)}`).join(" ")}>`;
    let ticks = 0; const beat = setInterval(() => ticks++, 20); const from = Date.now();
    try { await expect(stillPage(slow, 600)).rejects.toThrow("Pick Source"); } finally { clearInterval(beat); }
    expect(Date.now() - from).toBeLessThan(5000);
    expect(ticks).toBeGreaterThan(5);
  });
  test("a folder swapped for .git between the check and the open is refused, in every reader", async () => {
    mkdirSync(join(ws, ".git")); put(".git/x.png", PNG); put(".git/x.txt", "remote"); mkdirSync(join(ws, "src")); put("src/x.png", PNG); put("src/x.txt", "mine");
    const swap = () => { renameSync(join(ws, "src"), join(ws, "moved")); symlinkSync(join(ws, ".git"), join(ws, "src")); };
    const back = () => { rmSync(join(ws, "src")); renameSync(join(ws, "moved"), join(ws, "src")); };
    for (const read of [() => sessionPreview(actor, id, "src/x.png"), () => sessionFile(actor, id, "src/x.txt"), () => sessionDownload(actor, id, "src/x.txt")]) {
      __setWorkspaceReadHooksForTests({ beforeOpen: swap });
      try { await expect(read()).rejects.toThrow("git's own records"); } finally { __setWorkspaceReadHooksForTests({}); back(); }
    }
  });
});
