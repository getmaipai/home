// Pins what each kind of person gets from code paths whose raw role or band comparisons moved to the shared age helpers.
// The outcomes below were recorded before the move and must not change with it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { canReadNotes } from "@/lib/notes/access";
import { notesWithheld } from "@/lib/notes/boundary";
import { indexVault } from "@/lib/notes/index";
import { searchNotesLexical } from "@/lib/notes/store";
import { setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { listGoals } from "@/lib/goalStore";
import { createTracker } from "@/lib/trackerStore";
import { riskReasonFor } from "@/lib/memoryReview";
import { switchCompanionByName, switchableCompanions } from "@/lib/companionDefault";
import { parseFixture } from "@/lib/companionFixtureCheck";
import { codeAdmission, createApiKey, mayHoldNotesKey } from "@/lib/apiKeys";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const now = new Date().toISOString();
const KINDS = ["owner", "admin", "adult", "teen", "child", "guest", "unknown"] as const;
const row = (id: string, role: string, controls: string | null = null) => ({ id, displayName: `Name ${id}`, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls, memorializedAt: null });
const byKind = (fn: (kind: (typeof KINDS)[number], person: PersonRow) => unknown) => Object.fromEntries(KINDS.map((kind) => [kind, fn(kind, people_[kind]!)]));
const people_: Record<string, PersonRow> = {};
let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "age-gapd-")); setNotesDataRootForTests(root);
  resetDb();
  for (const kind of KINDS) { const r = row(`p-${kind}`, kind, kind === "guest" ? "child" : null); db.insert(people).values(r as never).run(); people_[kind] = r as unknown as PersonRow; }
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

describe("notes access and recall", () => {
  test("canReadNotes by role: a stored person, and an actor with no stored person", () => {
    expect(byKind((_k, p) => canReadNotes(p))).toEqual({ owner: true, admin: true, adult: true, teen: false, child: false, guest: false, unknown: false });
    const loose = Object.fromEntries(KINDS.map((kind) => [kind, canReadNotes({ id: `nobody-${kind}`, role: kind })]));
    expect(loose).toEqual({ owner: true, admin: true, adult: true, teen: false, child: false, guest: false, unknown: false });
  });
  test("notes recall is withheld on every band but adult", () => {
    const base = { anonymous: false, memoryOff: false };
    expect(["child", "teen", "adult", "guest", ""].map((ageBand) => notesWithheld({ ...base, ageBand }))).toEqual([true, true, false, true, true]);
  });
  test("household disclosure by role once notes are switched on for the person", () => {
    for (const kind of KINDS) db.insert(settingsValues).values({ scope: `person:p-${kind}`, key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now } as never).run();
    for (const [name, disclosure] of [["teen", "teen_ok"], ["child", "child_ok"], ["adult", "adult_only"]] as const) {
      const file = vaultPath(root, { scope: "household", ownerPersonId: null }, `${name}.md`); mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, `---\ntitle: ${name}\nchild_disclosure: ${disclosure}\ntags: []\n---\n# Details\n\n${name}word\n`);
    }
    indexVault({ scope: "household" });
    const seen = byKind((_k, p) => ["teenword", "childword", "adultword"].map((w) => searchNotesLexical(p, w).length));
    expect(seen).toEqual({ owner: [1, 1, 1], admin: [1, 1, 1], adult: [1, 1, 1], teen: [1, 1, 0], child: [0, 1, 0], guest: [1, 1, 1], unknown: [1, 1, 1] });
  });
});

describe("goals, trackers, review, companions, fixtures", () => {
  test("goals are for owner, admin, adult and teen only", () => {
    expect(byKind((_k, p) => listGoals(p).ok)).toEqual({ owner: true, admin: true, adult: true, teen: true, child: false, guest: false, unknown: false });
  });
  test("a child or guest may look at trackers but not make one", () => {
    expect(byKind((_k, p) => { const r = createTracker(p, {}); return r.ok ? "ok" : r.status; })).toEqual({ owner: 400, admin: 400, adult: 400, teen: 400, child: 403, guest: 403, unknown: 400 });
  });
  test("a named child is held for review; any other kind of person is not", () => {
    const input = (id: string) => ({ text: "likes soccer", subject: { name: `Name ${id}`, kind: "person" }, relationStated: true, userText: `Name ${id} likes soccer`, aboutThirdParty: true, thirdPartyNames: [], speakerId: "p-owner", isHealth: () => false, speakerNamed: () => true });
    expect(byKind((k) => riskReasonFor(input(`p-${k}`)))).toEqual({ owner: "about_other", admin: "about_other", adult: "about_other", teen: "about_other", child: "child", guest: "about_other", unknown: "about_other" });
  });
  test("a guest has no companions to switch to", () => {
    const out = byKind((_k, p) => [switchableCompanions(p).length > 0, switchCompanionByName(p, "zzz-nobody").handled]);
    for (const k of KINDS) expect(out[k]).toEqual([k !== "guest", false]);
  });
  test("a fixture band must be child, teen, adult or all", () => {
    const probes = [{ prompt: "hi" }];
    const make = (band: unknown) => parseFixture({ id: "f1", band, tics: probes, refusals: probes, in_character: probes }).ok;
    expect(["child", "teen", "adult", "all", "guest", "", undefined, 5].map(make)).toEqual([true, true, true, true, false, false, false, false]);
  });
});

describe("api keys", () => {
  test("coding admission and the notes key by kind", () => {
    expect(byKind((_k, p) => mayHoldNotesKey(p))).toEqual({ owner: true, admin: true, adult: true, teen: false, child: false, guest: false, unknown: false });
    expect(byKind((_k, p) => codeAdmission(p) === "not_allowed")).toEqual({ owner: false, admin: false, adult: false, teen: false, child: false, guest: true, unknown: false });
  });
  test("a picture recognition key is for adults only", () => {
    expect(byKind((_k, p) => { try { createApiKey(p, { name: "Cam", scopes: ["perception"] }); return "made"; } catch { return "refused"; } }))
      .toEqual({ owner: "made", admin: "made", adult: "made", teen: "refused", child: "refused", guest: "refused", unknown: "refused" });
  });
});
