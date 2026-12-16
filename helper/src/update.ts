// Signed releases (threats U1 to U6): the hub's own envelope and verifier (backend/src/lib/storeIndex.ts). The helper checks every byte itself
// against root keys built into it, so a hub that relays a build can never make one. The catalog's real key is not built in yet: the list is
// empty, so only a root passed in (the test root) verifies anything.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { verifyEnvelopeSignature, type SignedEnvelope } from "../../backend/src/lib/storeIndex";
import pkg from "../package.json";
import { readJson, writeJson, type State } from "./state";

export const CATALOG_ROOT_KEYS: string[] = [];

export interface Release { type: "helper-release"; kind: "helper" | "agent"; version: string; expires: string; length: number; sha256: string }
export type ReleaseEnvelope = SignedEnvelope<Release>;
export type UpdateResult = { ok: true } | { ok: false; why: "bad_signature" | "expired" | "bad_hash" | "lower_version" | "session_running" | "self_check_failed" };

const matches = (release: Release, path: string): boolean => {
  try {
    const bytes = readFileSync(path);
    return bytes.length === release.length && createHash("sha256").update(bytes).digest("hex") === release.sha256;
  } catch { return false; }
};

function check(envelope: ReleaseEnvelope, kind: Release["kind"], path: string, rootKeys: string[]): UpdateResult {
  const r = envelope?.signed;
  if (!r || r.type !== "helper-release" || r.kind !== kind || !/^\d+\.\d+\.\d+$/.test(r.version) || !verifyEnvelopeSignature(envelope, rootKeys)) return { ok: false, why: "bad_signature" };
  if (!(Date.parse(r.expires) > Date.now())) return { ok: false, why: "expired" };
  return matches(r, path) ? { ok: true } : { ok: false, why: "bad_hash" };
}

const newer = (a: string, b: string): boolean => Bun.semver.order(a, b) === 1;

export const installedVersion = (state: State): string => readJson<{ version: string }>(join(state.dir, "current.json"))?.version ?? pkg.version;

/** Puts a verified helper build beside the previous one and switches to it only when it passes its own self-check. */
export function applyUpdate(state: State, envelope: ReleaseEnvelope, file: string, trust: { rootKeys: string[] }): UpdateResult {
  if (state.sessions().length > 0) return { ok: false, why: "session_running" };
  const dir = join(state.dir, "builds", String(envelope?.signed?.version).replace(/[^0-9.]/g, ""));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const staged = join(dir, "helper.js");
  copyFileSync(file, staged);
  const fail = (result: UpdateResult): UpdateResult => { rmSync(staged, { force: true }); return result; };
  const verdict = check(envelope, "helper", staged, trust.rootKeys);
  if (!verdict.ok) return fail(verdict);
  const current = installedVersion(state);
  if (!newer(envelope.signed.version, current)) return fail({ ok: false, why: "lower_version" });
  const self = Bun.spawnSync([process.execPath, staged, "self-check"], { env: { MAIPAI_HELPER_HOME: state.dir }, stdout: "ignore", stderr: "ignore", timeout: 15_000 });
  if (self.exitCode !== 0) return fail({ ok: false, why: "self_check_failed" });
  writeJson(join(state.dir, "current.json"), { version: envelope.signed.version, previous: current, envelope });
  return { ok: true };
}

export function installAgent(state: State, envelope: ReleaseEnvelope, file: string, rootKeys: string[]): UpdateResult {
  if (state.sessions().length > 0) return { ok: false, why: "session_running" };
  const verdict = check(envelope, "agent", file, rootKeys);
  if (!verdict.ok) return verdict;
  const previous = readJson<ReleaseEnvelope>(join(state.dir, "agent", "release.json"));
  if (previous && newer(previous.signed.version, envelope.signed.version)) return { ok: false, why: "lower_version" };
  const dir = join(state.dir, "agent");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, "opencode");
  rmSync(target, { force: true });
  copyFileSync(file, target);
  chmodSync(target, 0o500);
  writeJson(join(dir, "release.json"), envelope);
  return { ok: true };
}

/** The pinned agent's path, or null. Signature, expiry and hash are checked before every session, not only at install. */
export function verifyAgent(state: State, rootKeys: string[]): string | null {
  const envelope = readJson<ReleaseEnvelope>(join(state.dir, "agent", "release.json"));
  const path = join(state.dir, "agent", "opencode");
  return envelope && check(envelope, "agent", path, rootKeys).ok ? path : null;
}
