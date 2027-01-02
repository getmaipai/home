// Code file panel: pictures, PDF and HTML are shown from bytes an agent wrote, so every one is held to the folder guard, a closed type list and a size cap.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { setHouseholdSettingValue } from "@/lib/settings";
import { sessionPreview } from "@/lib/codingFilePreview";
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
  test("an HTML file is not previewed", async () => {
    put("page.html", "<p>Hello</p>"); put("page.HTM", "<p>Hello</p>");
    for (const name of ["page.html", "page.HTM"]) expect([name, (await client.get(url(name))).status]).toEqual([name, 400]);
  });
});
