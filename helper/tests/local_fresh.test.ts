// R18 on a paired computer: a fresh helper has no Pi; the pinned release installs; an old, tampered or wrongly signed one is refused with a reason the hub turns into a
// plain line. What cannot be proven here: no signed Pi release exists yet (CATALOG_ROOT_KEYS is empty), so nothing verifies except against a root passed in. The
// helper also has no pinned Pi version of its own to compare with the hub's pin; it only refuses to go backwards. Both are reported as gaps, not faked.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codingFailureLine } from "../../backend/src/lib/codingFailureCopy";
import { openState } from "../src/state";
import { CATALOG_ROOT_KEYS, installAgent, installedVersion, verifyAgent, type ReleaseEnvelope } from "../src/update";
import pkg from "../package.json";

const temps: string[] = [];
const temp = (name: string): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), `mph-fresh-${name}-`))); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const root = generateKeyPairSync("ed25519"); const rootPem = root.publicKey.export({ type: "spki", format: "pem" }) as string;
const stranger = generateKeyPairSync("ed25519");
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
const BODY: Record<string, string> = { "guards.mjs": "// guards", "approval.mjs": "// approval", "subagent.mjs": "// subagent" };
const hashes = Object.fromEntries(Object.entries(BODY).map(([n, t]) => [n, createHash("sha256").update(t).digest("hex")]));
const extensions = (): string => { const d = temp("ext"); for (const [n, t] of Object.entries(BODY)) writeFileSync(join(d, n), t); return d; };
function release(version: string, bytes: Buffer, key = root.privateKey): ReleaseEnvelope {
  const signed = { type: "helper-release" as const, kind: "agent" as const, version, expires: new Date(Date.now() + 86_400_000).toISOString(), length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), files: hashes };
  return { signed, signatures: [{ keyid: "test", sig: sign(null, Buffer.from(JSON.stringify(sorted(signed))), key).toString("base64") }] };
}
const download = (text: string): { file: string; bytes: Buffer } => { const file = join(temp("dl"), "pi"); writeFileSync(file, text); return { file, bytes: readFileSync(file) }; };

describe("a fresh helper", () => {
  test("has no Pi: nothing is verified, so a run is refused as agent_unverified, which the hub words as install the agent again", () => {
    const state = openState(temp("state"));
    expect(verifyAgent(state, [rootPem])).toBeNull();
    expect(installedVersion(state)).toBe(pkg.version);
    const line = codingFailureLine("agent_unverified");
    expect(line).toContain("could not check its coding agent"); expect(line).toContain("Install the agent again"); expect(line).not.toMatch(/\u2014/);
  });
  test("after install-agent with the pinned release, Pi is present and its version is the release's", () => {
    const state = openState(temp("state")); const { file, bytes } = download("pi 1.6.0 binary");
    expect(installAgent(state, release("1.6.0", bytes), file, [rootPem], extensions())).toEqual({ ok: true });
    const found = verifyAgent(state, [rootPem]);
    expect(found?.path).toBe(join(state.dir, "agent", "pi"));
    expect(JSON.parse(readFileSync(join(state.dir, "agent", "release.json"), "utf8")).signed.version).toBe("1.6.0");
  });
});

describe("an old, changed or wrongly signed Pi", () => {
  test("a newer release replaces an old one; going back to an older one is refused and the installed one stays", () => {
    const state = openState(temp("state")); const old = download("pi 1.5.0"); const now = download("pi 1.6.0");
    expect(installAgent(state, release("1.5.0", old.bytes), old.file, [rootPem], extensions()).ok).toBe(true);
    expect(installAgent(state, release("1.6.0", now.bytes), now.file, [rootPem], extensions()).ok).toBe(true);
    expect(installAgent(state, release("1.5.0", old.bytes), old.file, [rootPem], extensions())).toEqual({ ok: false, why: "lower_version" });
    expect(JSON.parse(readFileSync(join(state.dir, "agent", "release.json"), "utf8")).signed.version).toBe("1.6.0");
    expect(verifyAgent(state, [rootPem])).not.toBeNull();
  });
  test("a Pi file changed after install is detected before the next session, not only at install", () => {
    const state = openState(temp("state")); const { file, bytes } = download("pi 1.6.0");
    installAgent(state, release("1.6.0", bytes), file, [rootPem], extensions());
    rmSync(join(state.dir, "agent", "pi")); writeFileSync(join(state.dir, "agent", "pi"), "pi 1.5.0 swapped in");
    expect(verifyAgent(state, [rootPem])).toBeNull();
  });
  test("a release signed by a key the helper does not trust, or with a changed file, installs nothing", () => {
    const state = openState(temp("state")); const { file, bytes } = download("pi 1.6.0");
    expect(installAgent(state, release("1.6.0", bytes, stranger.privateKey), file, [rootPem], extensions())).toEqual({ ok: false, why: "bad_signature" });
    expect(installAgent(state, release("1.6.0", Buffer.from("other bytes")), file, [rootPem], extensions())).toEqual({ ok: false, why: "bad_hash" });
    expect(verifyAgent(state, [rootPem])).toBeNull();
  });
});

describe("what cannot be proven yet", () => {
  test("no root key is built into the helper, so no real release verifies: a signed Pi release for paired computers does not exist yet", () => {
    expect(CATALOG_ROOT_KEYS).toEqual([]);
    const state = openState(temp("state")); const { file, bytes } = download("pi 1.6.0");
    expect(installAgent(state, release("1.6.0", bytes), file, CATALOG_ROOT_KEYS, extensions())).toEqual({ ok: false, why: "bad_signature" });
  });
  // G2: the helper never compares its Pi with the version the hub pins (backend CODE_AGENT_MANIFEST.pi), and its hello frame carries no Pi version, so a helper holding an
  // old but validly signed Pi runs it. The contract below is what Home needs: the helper reports `agent_version`. Fails until update.ts exports `agentVersion(state)`.
  test.failing("G2: the helper can say which Pi version it holds, so the hub can ask for the pinned one", async () => {
    const state = openState(temp("state")); const { file, bytes } = download("pi 1.5.0");
    installAgent(state, release("1.5.0", bytes), file, [rootPem], extensions());
    const mod = (await import("../src/update")) as Record<string, unknown>;
    expect(typeof mod.agentVersion).toBe("function");
    expect((mod.agentVersion as (s: unknown) => string | null)(state)).toBe("1.5.0");
  });
});
