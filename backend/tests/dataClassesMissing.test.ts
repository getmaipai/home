// DATA-LOCATION-01e: the running hub's watch over its data classes, checked
// against a real location record and real folders under a temp dir (the same
// shape tests/holdMode.test.ts uses), with the issue rows read back through
// lib/issues.ts's own listIssues().
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkFolderMarker, classGeneration, resolveClassLocation, readDataLocation, writeDataLocation, writeFolderMarker } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { resolveLocations } from "@/lib/dataRecord";
import { missingClasses } from "@/lib/holdMode";
import { STORAGE_CLASS_ISSUE_SOURCE, checkStorageOnce, startStorageWatch } from "@/lib/storageWatch";
import { listIssues } from "@/lib/issues";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { __setClassDirForTests, classDir } from "@/lib/paths";
import { ClassUnavailableError } from "@/lib/classFolders";
import { downloadUrl } from "@/lib/modelDownload";
import { listInstalledReferenceFlavours } from "@/lib/referenceLibrary";
import { WAKEWORD_STOCK_DETECTOR } from "@/lib/wakewordAssets";
import { ensureSileroVadAsset } from "@/lib/sttAssets";
import { VISION_FOCAL_CROP } from "@/lib/visionFocalAsset";
import { createAttachment, readAttachment, readAttachmentForConversation } from "@/lib/attachments";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { newConversationTurnId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { deleteClonedVoice, getClonedVoiceFile, saveClonedVoice } from "@/lib/clonedVoices";
import { synthesizeSpeech } from "@/lib/tts";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { startStackFixture } from "./stackFixture";
import { executeStep } from "@/lib/projects/steps";
import type { PlanStep, Project } from "@/lib/projects/types";
import { __resetPackageCachesForTests, loadManifestOnly, loadPackage } from "@/lib/plugins";
import { recoverInterruptedPackageInstalls, rollback } from "@/lib/store";
import { cleanupStaleSnapshots } from "@/lib/backup";
import { createDevice } from "@/lib/devices";
import { appendLogLine } from "@/lib/log";
import { cachedFetch } from "@/lib/packageCache";
import { getAnswerImage, putAnswerImage } from "@/lib/answerImages/cache";
import { recordTransition } from "@/lib/chatTransitions";
import { conversationTurns, notificationDeliveries, packageInstalls, people } from "@/db/schema";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const dirs: string[] = [];

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  resetDb();
});

interface Checkout {
  base: string;
  repo: string;
  data: string;
  record: string;
}

/** A checkout that owns its location record: every class folder exists and
 * carries its marker, so nothing is missing until a test removes one. */
function checkout(): Checkout {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "maipai-watch-")));
  dirs.push(base);
  const repo = join(base, "repo");
  const data = join(repo, "data");
  const record = join(base, "account", "data-location.json");
  mkdirSync(data, { recursive: true });
  for (const cls of DATA_CLASSES) {
    const root = cls.default.base === "root" ? data : dirname(data);
    const folder = join(root, ...cls.default.subpath.split("/"));
    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: cls.id, householdFolderId: HOUSEHOLD, generation: 1 });
  }
  writeDataLocation(record, {
    schema: 2,
    productRoot: repo,
    householdFolderId: HOUSEHOLD,
    root: { path: data },
    classes: Object.fromEntries(DATA_CLASSES.map((cls) => [cls.id, { path: null, generation: 1 }])),
    writtenAt: new Date().toISOString(),
    writtenBy: "init" as const,
    move: null,
  }, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
  return { base, repo, data, record };
}

function locations(c: Checkout) {
  return resolveLocations({ env: { MAIPAI_DATA_LOCATION_PATH: c.record }, repoRoot: c.repo });
}

/** The folder a class resolves to right now, which is also what makes it missing when removed. */
function folderFor(c: Checkout, id: string): string {
  return resolveClassLocation(DATA_CLASSES.find((cls) => cls.id === id)!, locations(c)).path;
}

const repairNotices = () => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "repairs.new")).all().length;

function exitSpy(): { codes: number[]; exit: (code: number) => void } {
  const codes: number[] = [];
  return { codes, exit: (code: number) => { codes.push(code); } };
}

describe("the storage watch", () => {
  test("a missing models folder raises a warning item naming the drive", async () => {
    const c = checkout();
    const record = readDataLocation(c.record)!;
    record.classes.models!.volume = { id: "VOL-MODELS", label: "Vault", relativePath: "" };
    writeDataLocation(c.record, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
    rmSync(folderFor(c, "models"), { recursive: true, force: true });

    await checkStorageOnce({ missing: () => missingClasses(locations(c)), exit: exitSpy().exit });

    const item = listIssues().find((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "models");
    expect(item).toBeDefined();
    expect(item!.severity).toBe("warning");
    expect(item!.title).toBe("MaiPai can't find its storage drive");
    expect(item!.detail).toContain(DATA_CLASSES.find((cls) => cls.id === "models")!.title);
    expect(item!.detail).toContain("Vault");
    expect(item!.detail.toLowerCase()).toContain("plug the drive in");
  });

  test("a missing projects folder raises an error item naming the folder path", async () => {
    const c = checkout();
    const folder = folderFor(c, "projects");
    rmSync(folder, { recursive: true, force: true });

    await checkStorageOnce({ missing: () => missingClasses(locations(c)), exit: exitSpy().exit });

    const item = listIssues().find((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "projects");
    expect(item).toBeDefined();
    expect(item!.severity).toBe("error");
    expect(item!.detail).toContain(DATA_CLASSES.find((cls) => cls.id === "projects")!.title);
    expect(item!.detail).toContain(folder);
  });

  test("an item is resolved once its folder is back", async () => {
    const c = checkout();
    const folder = folderFor(c, "logs");
    rmSync(folder, { recursive: true, force: true });
    const deps = { missing: () => missingClasses(locations(c)), exit: exitSpy().exit };

    await checkStorageOnce(deps);
    expect(listIssues().some((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "logs")).toBe(true);

    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: "logs", householdFolderId: HOUSEHOLD, generation: 1 });
    await checkStorageOnce(deps);

    const open = listIssues().filter((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE);
    expect(open.some((row) => row.key === "logs")).toBe(false);
    const history = listIssues({ includeResolved: true }).find((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "logs");
    expect(history?.resolved_at).not.toBeNull();
  });

  test("a missing records class asks for the restart and raises nothing", async () => {
    const c = checkout();
    rmSync(folderFor(c, "records"), { recursive: true, force: true });
    const spy = exitSpy();

    await checkStorageOnce({ missing: () => missingClasses(locations(c)), exit: spy.exit });

    expect(spy.codes).toEqual([75]);
    expect(listIssues({ includeResolved: true })).toHaveLength(0);
  });

  test("the watch stays quiet while there is no location record", () => {
    const empty = mkdtempSync(join(tmpdir(), "maipai-watch-empty-"));
    dirs.push(empty);
    const bare = resolveLocations({ env: {}, repoRoot: join(empty, "nowhere") });
    expect(bare.record).toBeNull();
    // Nothing to compare against, so no timer and no work: this only has to
    // not throw, and the handle stays unref'd so a test run still ends.
    startStorageWatch(bare, 60_000);
  });

  test("the marker check agrees with what the watch reports", () => {
    const c = checkout();
    const loc = locations(c);
    expect(loc.record).not.toBeNull();
    const logs = folderFor(c, "logs");
    expect(checkFolderMarker(logs, { class: "logs", householdFolderId: HOUSEHOLD, generation: classGeneration(loc.record!, "logs") }).ok).toBe(true);
    expect(missingClasses(loc)).toHaveLength(0);
  });

  test("several classes on one missing disk send one notification", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const entry = (id: string) => ({ id, title: id, path: `/Volumes/Big/${id}`, label: "Big", holds: false });
    const before = repairNotices();
    await checkStorageOnce({ missing: () => [entry("people-files")], exit: exitSpy().exit });
    const single = repairNotices() - before;
    expect(single).toBeGreaterThan(0);
    resetDb();
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const start = repairNotices();
    await checkStorageOnce({ missing: () => [entry("people-files"), entry("projects"), entry("backups")], exit: exitSpy().exit });
    expect(repairNotices() - start).toBe(single);
  });
});
// One block per row of the design record's degraded-modes table. The class is
// moved aside and counted as recorded, which is what a boot with its drive away
// looks like to every feature; `back()` returns it, with no restart. The table's
// `tts-models` row has no class in Home: the Stack owns those files.
const moved: { id: string; folder: string; marked: boolean }[] = [];

function away(...ids: string[]): void {
  for (const id of ids) {
    const folder = classDir(id);
    const marked = existsSync(join(folder, "maipai-folder.json"));
    if (existsSync(folder)) renameSync(folder, `${folder}.away`);
    moved.push({ id, folder, marked });
    __setClassDirForTests(id, folder, true);
  }
}

/** The drive is plugged in again; the classes stay recorded, as in a running hub. */
function back(): void {
  for (const { id, folder } of moved) {
    rmSync(folder, { recursive: true, force: true });
    if (existsSync(`${folder}.away`)) renameSync(`${folder}.away`, folder);
    else mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: id, householdFolderId: HOUSEHOLD, generation: 1 });
  }
}

afterEach(() => {
  back();
  for (const { id, folder, marked } of moved.splice(0)) {
    if (!marked) rmSync(join(folder, "maipai-folder.json"), { force: true });
    __setClassDirForTests(id, null);
  }
});

async function household() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  return { client, actor };
}

async function everydayWorks(client: TestClient): Promise<void> {
  for (const path of ["/api/auth/me", "/api/people", "/api/memory", "/api/settings?scope=household"]) {
    expect({ path, status: (await client.get(path)).status }).toEqual({ path, status: 200 });
  }
}

function chatTurn(actor: { id: string }): { conversationId: string; turnId: string } {
  const conversation = resolveOrCreateConversation(db.select().from(people).where(eq(people.id, actor.id)).get()!, "chat");
  if (!conversation.ok) throw new Error(conversation.error);
  const turnId = newConversationTurnId();
  db.insert(conversationTurns).values({ id: turnId, personId: actor.id, surface: "chat", conversationId: conversation.value.id, userText: "note", replyText: "ok", source: "model", safetyAction: "allow", createdAt: new Date().toISOString(), hlc: nextHlc() }).run();
  return { conversationId: conversation.value.id, turnId };
}

const download = (id: string, file: string) => downloadUrl("http://192.0.2.1/x", join(classDir(id), file), { expectedSha256: "0".repeat(64) });

describe("each degraded class answers unavailable and leaves the rest working", () => {
  test("models and engines: answers unavailable to a download, the household still works", async () => {
    const { client } = await household();
    away("models", "engines");
    await expect(download("models", "m.gguf")).rejects.toThrow(ClassUnavailableError);
    await expect(download("engines", "e.bin")).rejects.toThrow(ClassUnavailableError);
    await everydayWorks(client);
    expect(existsSync(classDir("models"))).toBe(false);
  });

  test("reference and sidecars: reference search answers unavailable, not an empty library", async () => {
    const { client } = await household();
    away("reference", "sidecars");
    for (const path of ["/api/reference/books", "/api/reference/search?q=otter"]) {
      const res = await client.get(path);
      expect({ path, status: res.status }).toEqual({ path, status: 503 });
    }
    expect(() => listInstalledReferenceFlavours()).toThrow(ClassUnavailableError);
    await everydayWorks(client);
    back();
    expect((await client.get("/api/reference/search?q=otter")).status).toBe(200);
  });

  test("wakeword-models and stt-models: voice assets answer unavailable, typed chat still works", async () => {
    const { client } = await household();
    away("wakeword-models", "stt-models");
    const res = await client.get(`/api/voice/wakeword/${WAKEWORD_STOCK_DETECTOR.file}`);
    expect(res.status).toBe(503);
    await expect(ensureSileroVadAsset()).rejects.toThrow(ClassUnavailableError);
    await everydayWorks(client);
  });

  test("vision-models: face assets answer unavailable", async () => {
    const { client } = await household();
    away("vision-models");
    const res = await client.get(`/api/vision/model/${VISION_FOCAL_CROP.file}`);
    expect(res.status).toBe(503);
    await everydayWorks(client);
  });

  test("people-files: viewing and adding attachments answers unavailable, chat without them works", async () => {
    const { client, actor } = await household();
    const turn = chatTurn(actor);
    const input = { ...turn, mediaType: "text/plain", bytes: new TextEncoder().encode("a note"), provenance: "composer:upload" };
    const saved = createAttachment(actor, input);
    if (!saved.ok) throw new Error(saved.error);
    away("people-files");
    expect(() => readAttachment(actor, saved.value.id)).toThrow(ClassUnavailableError);
    expect(() => readAttachmentForConversation(actor, turn.conversationId, saved.value.id)).toThrow(ClassUnavailableError);
    expect(() => createAttachment(actor, { ...input, bytes: new TextEncoder().encode("another") })).toThrow(ClassUnavailableError);
    chatTurn(actor);
    await everydayWorks(client);
    back();
    expect(readAttachment(actor, saved.value.id).ok).toBe(true);
  });

  test("cloned-voices: the clip answers unavailable and speech uses the default voice", async () => {
    const { actor } = await household();
    const saved = saveClonedVoice(actor, "Marlow", new Uint8Array([1, 2, 3, 4]), "audio/wav");
    if (!saved.ok) throw new Error(saved.error);
    const sent: (string | null)[] = [];
    const fixture = startStackFixture({ "POST /v1/audio/speech": async (req) => { sent.push(((await req.formData()).get("voice_url") as string | null) ?? null); return new Response(new Uint8Array(44)); } });
    setHouseholdSettingValue("engines.stack.url", fixture.url);
    __setStackClientForTests(fixture.client);
    try {
      away("cloned-voices");
      expect(() => getClonedVoiceFile(saved.value.id)).toThrow(ClassUnavailableError);
      expect(() => deleteClonedVoice(actor, saved.value.id)).toThrow(ClassUnavailableError);
      expect((await synthesizeSpeech("good morning", saved.value.id)).ok).toBe(true);
      expect(sent.at(-1) ?? "").not.toContain(saved.value.id);
      back();
      expect(getClonedVoiceFile(saved.value.id)).not.toBeNull();
    } finally {
      __setStackClientForTests(null);
      __resetStackEngineForTests();
      fixture.stop();
    }
  });

  test("projects: a run answers unavailable, the project records stay readable", async () => {
    const { client, actor } = await household();
    away("projects");
    const project = {
      id: "project-away", provenance: { person: actor },
      steps: [{ stepId: "draft", state: "done", artifactIds: ["a1"] }, { stepId: "check", state: "running", artifactIds: [] }],
      artifacts: [{ id: "a1", kind: "document", path: join(classDir("projects"), "project-away", "draft.md") }],
    } as unknown as Project;
    await expect(executeStep(project, { id: "check", kind: "gate", needs: ["draft"], params: { target: "draft" } } as unknown as PlanStep)).rejects.toThrow(ClassUnavailableError);
    await everydayWorks(client);
  });

  test("packages: a store package answers unavailable, bundled ones still load", async () => {
    await household();
    db.insert(packageInstalls).values({ packageId: "store-thing", version: "1.0.0", previousVersion: "0.9.0", channel: "stable", sourceCommit: "test", permissions: "[]", installedAt: new Date().toISOString() }).run();
    __resetPackageCachesForTests();
    away("packages");
    for (const loaded of [loadManifestOnly("store-thing"), loadPackage("store-thing")]) {
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) expect(loaded.error).toContain("Reconnect the drive");
    }
    expect(loadManifestOnly("weather").ok).toBe(true);
    await expect(rollback("store-thing")).rejects.toThrow(ClassUnavailableError);
    recoverInterruptedPackageInstalls();
    expect(db.select().from(packageInstalls).all()).toHaveLength(1);
    expect(existsSync(classDir("packages"))).toBe(false);
  });

  test("backups: listing and running answer unavailable, and boot's sweep does not stop the hub", async () => {
    const { client } = await household();
    away("backups");
    expect(cleanupStaleSnapshots()).toBe(0);
    expect((await client.get("/api/backups")).status).toBe(503);
    expect((await client.post("/api/backups/run", {})).status).toBe(503);
    await everydayWorks(client);
    expect(existsSync(classDir("backups"))).toBe(false);
    back();
    expect((await client.get("/api/backups")).status).toBe(200);
  });

  test("received-backups: a device's push answers unavailable", async () => {
    const { client, actor } = await household();
    const device = createDevice("robot", "Home robot", actor.id);
    away("received-backups");
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3])], "robot-backup.db.enc"));
    form.append("deviceId", device.id);
    expect((await client.postForm("/api/backups/received", form)).status).toBe(503);
    expect(existsSync(classDir("received-backups"))).toBe(false);
    await everydayWorks(client);
  });

  test("logs, cache, favicons, runtime, previews, answer images and labels: the rest answers, nothing answers unavailable", async () => {
    const { client } = await household();
    const ids = ["logs", "cache", "favicons", "runtime", "previews", "answer-images", "labels"];
    away(...ids);
    appendLogLine("still running");
    const value = await cachedFetch("weather", { ttl_s: 60 } as never, "https://example.com/a", undefined, async () => ({ sunny: true }));
    expect(value).toEqual({ sunny: true });
    const id = await putAnswerImage({ tile: new Uint8Array([1]), full: new Uint8Array([2]), band: "adult" });
    expect(await getAnswerImage(id, "adult", "tile")).toEqual(new Uint8Array([1]));
    recordTransition("max_load", 5_000);
    await everydayWorks(client);
    for (const cls of ids) expect({ cls, created: existsSync(classDir(cls)) }).toEqual({ cls, created: false });
  });
});
