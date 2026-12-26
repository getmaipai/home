#!/usr/bin/env bun
// Intent: seed the demo household (Sage, Marlow, Nova) into a data folder for dev and screenshots.
import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { seedCodeChangesDemo, seedCodeDemoProject, seedCodeDemoSessions, seedDemoChats } from "./seedCodeDemo";
import { seedToursDisabledForCapture } from "./screenshotTourSeed";
import { DEMO_ALBUMS, writeDemoMusic } from "./seedMusic";

export interface SeedOptions {
  baseUrl: string;
  dataDir: string;
  secret?: string;
  stackUrl?: string | null;
  searxngUrl?: string | null;
  homePlace?: string | null;
  /** False skips the demo music (the default is to seed it). */
  music?: boolean;
}

export function seedComp18Errands(db: Database, personId: string, companionId: string): void {
  if (process.env.MAIPAI_DEV_SEED !== "1") return;
  const now = new Date().toISOString();
  const base = { person_id: personId, choices: "[]", found: "[]", link: null, error: null, budget: JSON.stringify({ steps_max: 8, model_calls_max: 3, deadline: new Date(Date.now() + 7 * 86_400_000).toISOString() }), used: JSON.stringify({ steps: 1, model_calls: 0 }), call_sheet: null, created_at: now, updated_at: now, deleted_at: null, provenance: "dev-seed", hlc: `${Date.now()}:0:comp18b`, companion_id: companionId };
  for (const row of [
    { id: "errand-comp18b-run", goal: "Compare two dishwashers", status: "running", step: "compare", question: null },
    { id: "errand-comp18b-wait", goal: "Find a dishwasher that fits the kitchen", status: "waiting", step: "ask", question: "Should I prioritize a quieter model or a lower price?" },
  ]) db.query("INSERT OR IGNORE INTO errands (id, person_id, goal, status, step, choices, found, question, link, error, budget, used, call_sheet, created_at, updated_at, deleted_at, provenance, hlc, companion_id) VALUES ($id, $person_id, $goal, $status, $step, $choices, $found, $question, $link, $error, $budget, $used, $call_sheet, $created_at, $updated_at, $deleted_at, $provenance, $hlc, $companion_id)").run({ $id: row.id, $person_id: base.person_id, $goal: row.goal, $status: row.status, $step: row.step, $choices: base.choices, $found: base.found, $question: row.question, $link: base.link, $error: base.error, $budget: base.budget, $used: base.used, $call_sheet: base.call_sheet, $created_at: base.created_at, $updated_at: base.updated_at, $deleted_at: base.deleted_at, $provenance: base.provenance, $hlc: base.hlc, $companion_id: base.companion_id });
}

export interface SeedResult {
  cookie: string;
  people: { sage: string; marlow: string; nova: string };
}

async function request(baseUrl: string, path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  if (init.cookie) headers.set("Cookie", init.cookie);
  return fetch(`${baseUrl}${path}`, { ...init, headers, signal: AbortSignal.timeout(30_000) });
}

async function requireOk(response: Response, label: string): Promise<void> {
  if (!response.ok) throw new Error(`${label}: ${response.status} ${await response.text()}`);
}

export async function seedDemoHousehold(options: SeedOptions): Promise<SeedResult> {
  const liveRoot = resolve(process.env.MAIPAI_LIVE_INSTALL_ROOT ?? "/usr/local/maipai-home");
  const target = resolve(options.dataDir);
  if (target === liveRoot || target.startsWith(`${liveRoot}/`)) throw new Error("Dev seed refuses to use the live install data directory");
  const secret = options.secret ?? "correcthorsebattery";
  const setup = await request(options.baseUrl, "/api/auth/setup", {
    method: "POST", body: JSON.stringify({ displayName: "Sage", secret }),
  });
  await requireOk(setup, "setup failed");
  const cookie = setup.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("setup response carried no session cookie");

  const settings: [string, unknown][] = [];
  if (options.stackUrl) settings.push(["engines.stack.url", options.stackUrl]);
  if (options.searxngUrl) settings.push(["search.searxng_url", options.searxngUrl]);
  // The dev seed turns Coding on for the household; only adults get it by default (teens and children need an explicit grant, which the demo never gives).
  if (process.env.MAIPAI_DEV_SEED === "1") settings.push(["coding.enabled", true], ["coding.adults_by_default", true]);
  for (const [key, value] of settings) {
    await requireOk(await request(options.baseUrl, "/api/settings", {
      method: "PUT", cookie, body: JSON.stringify({ scope: "household", key, value }),
    }), `setting ${key} failed`);
  }

  for (const person of [{ displayName: "Marlow", role: "teen" }, { displayName: "Nova", role: "child" }]) {
    await requireOk(await request(options.baseUrl, "/api/people", { method: "POST", cookie, body: JSON.stringify(person) }), `creating ${person.displayName} failed`);
  }
  const rosterResponse = await request(options.baseUrl, "/api/people", { cookie });
  await requireOk(rosterResponse, "listing people failed");
  const roster = await rosterResponse.json() as { id: string; display_name: string }[];
  const sage = roster.find((person) => person.display_name === "Sage");
  const marlow = roster.find((person) => person.display_name === "Marlow");
  const nova = roster.find((person) => person.display_name === "Nova");
  if (!sage || !marlow || !nova) throw new Error("the seeded roster is missing Sage, Marlow, or Nova");
  const people = { sage: sage.id, marlow: marlow.id, nova: nova.id };

  const clips = Bun.spawnSync(["bun", "run", "scripts/devDemoClips.ts", "--data-dir", options.dataDir, "--sage", sage.id, "--marlow", marlow.id], { cwd: join(import.meta.dir, "..", "backend"), stdout: "pipe", stderr: "pipe", env: { ...process.env, MAIPAI_DATA_DIR: options.dataDir } });
  if (clips.exitCode !== 0) throw new Error(`seeding demo clips failed: ${clips.stderr.toString().trim() || clips.stdout.toString().trim()}`);

  await requireOk(await request(options.baseUrl, "/api/settings", {
    method: "PUT", cookie, body: JSON.stringify({ scope: "household", key: "home.robots.enabled", value: true }),
  }), "enabling robots for the demo household failed");
  const robotRequest = await request(options.baseUrl, "/api/auth/quick-connect/code", {
    method: "POST", body: JSON.stringify({ label: "Rover", kind: "robot", capabilities: [] }),
  });
  await requireOk(robotRequest, "requesting demo robot pairing failed");
  const pairing = await robotRequest.json() as { code: string; poll_token: string };
  await requireOk(await request(options.baseUrl, "/api/auth/quick-connect/approve", {
    method: "POST", cookie, body: JSON.stringify({ code: pairing.code }),
  }), "approving demo robot pairing failed");
  const robotPoll = await request(options.baseUrl, `/api/auth/quick-connect/poll?poll_token=${encodeURIComponent(pairing.poll_token)}`);
  await requireOk(robotPoll, "pairing demo robot failed");
  const paired = await robotPoll.json() as { status: string; device_token?: string };
  if (paired.status !== "approved" || !paired.device_token) throw new Error("demo robot pairing was not approved");
  const robotsResponse = await request(options.baseUrl, "/api/devices/robots", { cookie });
  await requireOk(robotsResponse, "listing demo robots failed");
  const robots = await robotsResponse.json() as Array<{ id: string; name: string }>;
  const rover = robots.find((device) => device.name === "Rover");
  if (!rover) throw new Error("paired demo robot Rover was not listed");
  const companionsResponse = await request(options.baseUrl, "/api/companions", { cookie });
  await requireOk(companionsResponse, "listing demo companions failed");
  const companionList = await companionsResponse.json() as { default_id?: string; companions?: { id: string; name?: string; display_name?: string }[] };
  if (!companionList.default_id) throw new Error("demo household has no default companion for Rover");
  await requireOk(await request(options.baseUrl, `/api/devices/${encodeURIComponent(rover.id)}`, {
    method: "PATCH", cookie, body: JSON.stringify({ area: "Living room" }),
  }), "setting Rover's room failed");
  for (const [key, value] of [["robot.companion.id", companionList.default_id], ["robot.face.color", "mint"]] as const) {
    await requireOk(await request(options.baseUrl, "/api/settings", {
      method: "PUT", cookie, body: JSON.stringify({ scope: `device:${rover.id}`, key, value }),
    }), `setting Rover's ${key} failed`);
  }

  const db = new Database(join(options.dataDir, "hub.db"));
  // The running hub writes at the same time; wait for its lock instead of failing the whole seed.
  db.exec("PRAGMA busy_timeout = 10000");
  try {
    seedToursDisabledForCapture(db, Object.values(people));
    seedPodcastSkipPreview(db, people.sage);
    if (process.env.MAIPAI_DEV_SEED === "1") seedComp18Errands(db, people.sage, companionList.default_id);
    seedCodeDemoSessions(db, people.sage, companionList.default_id);
    seedCodeDemoProject(db, people.sage, options.dataDir);
    // The pull request and rewind demo sessions go through the hub's own stores; if Code is off for Sage the rest of the demo still seeds.
    await seedCodeChangesDemo(db, people.sage, options.dataDir).catch((e: unknown) => console.warn(`seed: the pull request and rewind demo sessions were skipped (${e instanceof Error ? e.message : "unknown error"}). Turn Coding on for Sage, then reseed.`));
    const defaultCompanion = companionList.companions?.find((c) => c.id === companionList.default_id);
    seedDemoChats(db, people, { id: companionList.default_id, name: defaultCompanion?.name ?? defaultCompanion?.display_name ?? "Your companion" });
  } finally {
    db.close();
  }

  const homePlace = options.homePlace === undefined ? "Seattle, WA" : options.homePlace;
  if (homePlace !== null) {
    const entityResponse = await request(options.baseUrl, "/api/entities", {
      method: "POST", cookie, body: JSON.stringify({ kind: "place", place_kind: "map", name: homePlace, scope: "household", geo: null }),
    });
    await requireOk(entityResponse, "creating household home place failed");
    const entity = await entityResponse.json() as { id: string };
    await requireOk(await request(options.baseUrl, "/api/settings", {
      method: "PUT", cookie, body: JSON.stringify({ scope: "household", key: "household.home", value: entity.id }),
    }), "setting household.home failed");
  }
  if (options.music !== false) {
    await seedDemoMusic(options.baseUrl, options.dataDir, cookie);
    seedDemoSongs(options.dataDir);
  }
  return { cookie, people };
}

/** PODCAST-SKIP preview rows: stable, local-only saved copies and analysis states. */
function seedPodcastSkipPreview(db: Database, ownerId: string): void {
  const now = new Date().toISOString();
  const sourceId = "msrc-podcastdemo";
  db.query(`INSERT OR IGNORE INTO media_sources (id,kind,scope,owner_person_id,label,feed_id,url,auto,paused,visible_to,archive,prune,created_at,hlc,provenance) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(sourceId, "feed", "household", ownerId, "The Kitchen Table Show", "feed-podcastdemo", "https://podcast.example.test/feed.xml", "{}", 0, '"household"', "[]", 0, now, `${Date.now()}:0:podseed`, `person:${ownerId}`);
  db.query(`INSERT OR IGNORE INTO feeds (id,url,title,publisher,band,package_id,person_id,etag,last_modified,poll_interval_s,next_poll_at,fail_count,quiet_until,enabled,hlc,provenance,created_at,updated_at,purpose) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run("feed-podcastdemo", "https://podcast.example.test/feed.xml", "The Kitchen Table Show", "example.test", "adult", null, null, null, null, 3600, "2099-01-01T00:00:00.000Z", 0, null, 1, `${Date.now()}:0:podseed`, `person:${ownerId}`, now, now, "podcast");
  const definitions = [
    { key: "three-breaks", title: "Three breaks and an intro", state: "ready", segments: [
      { id: "demo-ad", kind: "ad", startSec: 120, endSec: 150, confidence: 0.99, source: "llm", status: "auto" },
      { id: "demo-sponsor", kind: "sponsor", startSec: 300, endSec: 330, confidence: 0.96, source: "llm", status: "auto" },
      { id: "demo-bumper", kind: "bumper", startSec: 330, endSec: 335, confidence: 0.97, source: "llm", status: "auto", groupId: "demo-group" },
      { id: "demo-intro", kind: "intro", startSec: 0, endSec: 20, confidence: 0.92, source: "llm", status: "auto" },
    ] },
    { key: "no-ads", title: "A quiet episode", state: "nothing_found", segments: [] },
    { key: "processing", title: "Checking this episode", state: "queued", segments: [] },
    { key: "offline", title: "Analysis needs a connection", state: "offline", segments: [] },
    { key: "needs-review", title: "Not analyzed yet", state: "not_processed", segments: [] },
    { key: "ready-mark", title: "Ready with marked intro", state: "ready", segments: [{ id: "demo-mark-intro", kind: "intro", startSec: 12, endSec: 42, confidence: 0.9, source: "llm", status: "auto" }] },
    { key: "skipping-off", title: "Break found with skipping off", state: "ready", segments: [{ id: "demo-selfpromo", kind: "selfpromo", startSec: 75, endSec: 100, confidence: 0.93, source: "llm", status: "auto" }] },
  ];
  for (const [index, episode] of definitions.entries()) {
    const itemId = `media-podcastdemo${index}`;
    const fileId = `file-podcastdemo${index}`;
    const sha = (index + 1).toString(16).padStart(64, "0");
    const jobId = episode.state === "queued" ? "demo-segments-queued" : null;
    db.query(`INSERT OR IGNORE INTO attachments (id,owner_person_id,conversation_id,turn_id,media_type,size,sha256,storage_path,retention,provenance,origin,media_source_id,deleted_at,trash_until,file_name,created_at,hlc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(fileId, ownerId, null, null, "audio/mpeg", 1000, sha, `podcast/demo/${episode.key}.mp3`, "kept", "podcast:dev-seed", "fetched", sourceId, null, null, null, now, `${Date.now()}:0:podseed`);
    db.query(`INSERT OR IGNORE INTO media_items (id,kind,title,description,source_id,loc_file_id,media_type,duration_s,playable,chapters,subtitles,locator_kind,external,advisory_explicit,advisory_source,band_ok,hidden,added_at,created_at,hlc,provenance) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(itemId, "podcast_episode", episode.title, "Seeded podcast skip preview", sourceId, fileId, "audio/mpeg", 1800, "original", "[]", "[]", "none", JSON.stringify({ extractor: "rss", id: `demo-${episode.key}`, url: `https://podcast.example.test/${episode.key}.mp3`, channel_id: sourceId, channel_name: "The Kitchen Table Show", published_at: new Date(Date.now() - index * 86400000).toISOString() }), 0, "tag", "child", 0, now, now, `${Date.now()}:0:podseed`, `person:${ownerId}`);
    if (["ready", "nothing_found"].includes(episode.state)) {
      const record = JSON.stringify({ fileSha256: sha, durationSec: 1800, segments: episode.segments, producedBy: { transcriptRevision: "demo", modelId: "preview", pipelineVersion: "1", createdAt: now }, cleanCopy: true, created_at: now, hlc: `${Date.now()}:0:podseed`, provenance: "stack:media.segments" });
      const recordId = `demo-record-${episode.key}`;
      db.query(`INSERT OR IGNORE INTO podcast_segment_records (sha256,pipeline_version,state,record_id,job_id,record,reason,updated_at) VALUES (?,?,?,?,?,?,?,?)`).run(sha, "1", episode.state, recordId, null, record, null, now);
      db.query(`INSERT OR IGNORE INTO podcast_segment_links (media_item_id,sha256,pipeline_version,state,record_id,job_id,record,reason,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(itemId, sha, "1", episode.state, recordId, null, record, null, now);
    } else {
      db.query(`INSERT OR IGNORE INTO podcast_segment_links (media_item_id,sha256,pipeline_version,state,record_id,job_id,record,reason,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(itemId, sha, "1", episode.state, null, jobId, null, episode.state === "offline" ? "Stack is offline; playback remains available. Try again later." : null, now);
    }
  }
}

const DEMO_STATIONS = [
  { name: "Porchlight FM", url: "https://radio.example.com/porchlight", tags: ["indie", "chill"], country_code: "US", codec: "mp3", bitrate_kbps: 128 },
  { name: "Quill Radio", url: "https://radio.example.com/quill", tags: ["folk", "acoustic"], country_code: "US", codec: "aac", bitrate_kbps: 96 },
];

/** MUSIC-DEMO-01: generated tunes, covers and lyrics in a folder of the dev data directory, added as a library folder, then a playlist,
 * a liked set, some history and two saved stations. The lookups that call outside services are switched off first, so seeding sends
 * nothing anywhere. The station addresses are example.com placeholders: they show on the pages but do not play. */
async function seedDemoMusic(baseUrl: string, dataDir: string, cookie: string): Promise<void> {
  for (const key of ["music.lyrics_online", "music.musicbrainz_match", "music.artist_wikimedia", "music.album_art_online"]) {
    await requireOk(await request(baseUrl, "/api/settings", { method: "PUT", cookie, body: JSON.stringify({ scope: "household", key, value: false }) }), `setting ${key} failed`);
  }
  const folder = join(dataDir, "demo-music");
  writeDemoMusic(folder);
  const added = await request(baseUrl, "/api/media/sources", { method: "POST", cookie, body: JSON.stringify({ label: "Demo music", path: folder, kinds: ["track"], prune: false }) });
  await requireOk(added, "adding the demo music folder failed");
  const expected = DEMO_ALBUMS.reduce((sum, album) => sum + album.tracks.length, 0);
  const byTitle = new Map<string, string>();
  for (let attempt = 0; attempt < 120 && byTitle.size < expected; attempt++) {
    const page = await request(baseUrl, "/api/media/items?kind=track&limit=200", { cookie });
    await requireOk(page, "listing demo tracks failed");
    for (const item of (await page.json() as { items: { id: string; title: string }[] }).items) byTitle.set(item.title, item.id);
    if (byTitle.size < expected) await Bun.sleep(500);
  }
  if (byTitle.size < expected) throw new Error(`the demo music scan found ${byTitle.size} of ${expected} tracks`);
  const idOf = (title: string): string => byTitle.get(title) ?? (() => { throw new Error(`demo track ${title} was not scanned`); })();

  const playlistResponse = await request(baseUrl, "/api/media/collections", { method: "POST", cookie, body: JSON.stringify({ kind: "playlist", title: "Evening wind-down" }) });
  await requireOk(playlistResponse, "making the demo playlist failed");
  const playlist = await playlistResponse.json() as { id: string };
  for (const title of ["Lamp and Lullaby", "Low Tide", "Porch Light", "Morning Fog", "Fireflies", "Small Hours"]) {
    await requireOk(await request(baseUrl, `/api/media/collections/${playlist.id}/items`, { method: "POST", cookie, body: JSON.stringify({ media_id: idOf(title) }) }), `adding ${title} to the playlist failed`);
  }
  for (const title of ["Paper Lanterns", "Night Shift", "Sunday Drive", "Fiddle Road", "Window Seat"]) {
    await requireOk(await request(baseUrl, "/api/media/collections/liked/items", { method: "POST", cookie, body: JSON.stringify({ media_id: idOf(title) }) }), `liking ${title} failed`);
  }
  for (const [title, seconds] of [["Sunday Drive", 24], ["Window Seat", 24], ["Chrome Garden", 24], ["Orchard Gate", 24], ["Kitchen Dance", 9]] as const) {
    await requireOk(await request(baseUrl, `/api/media/progress/${idOf(title)}`, {
      method: "PUT", cookie, body: JSON.stringify({ position: { seconds }, duration_s: 24, event: seconds >= 24 ? "finish" : "play", immediate: true }),
    }), `recording a play of ${title} failed`);
  }
  for (const station of DEMO_STATIONS) {
    const saved = await request(baseUrl, "/api/plugins/audio/radio/stations", { method: "POST", cookie, body: JSON.stringify(station) });
    // The audio package is switched off when its startup test cannot run (for example no cached deno modules); the rest of the demo household still seeds.
    if (saved.status === 404) { console.error(`Skipped the demo station ${station.name}: the audio package is not running here.`); continue; }
    await requireOk(saved, `saving station ${station.name} failed`);
  }
}

/** MUSIC-DEMO-02: six finished AI-made songs for the owner (scripts/seedSongs.ts), run as its own process on the dev data directory. */
function seedDemoSongs(dataDir: string): void {
  const run = Bun.spawnSync(["bun", "run", join(import.meta.dir, "seedSongs.ts"), "--data-dir", dataDir], { stdout: "pipe", stderr: "pipe", env: { ...process.env, MAIPAI_SEED_SONGS_FORCE: "1" } }); // the seeder just made this directory itself; the dev-path guard in seedSongs.ts is for running it by hand
  if (run.exitCode !== 0) throw new Error(`seeding the demo songs failed: ${run.stderr.toString().trim() || run.stdout.toString().trim()}`);
}

function parseArgs(args: string[]): SeedOptions {
  const values = new Map<string, string>();
  let noPlace = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--no-place") { noPlace = true; continue; }
    if (!["--base", "--data-dir", "--stack", "--searxng", "--secret"].includes(arg)) throw new Error(`unknown argument: ${arg}`);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`missing value for ${arg}`);
    values.set(arg, value);
  }
  const baseUrl = values.get("--base");
  const dataDir = values.get("--data-dir");
  if (!baseUrl || !dataDir) throw new Error("usage: bun run scripts/seed.ts --base <url> --data-dir <dir> [--stack <url>] [--searxng <url>] [--secret <s>] [--no-place]");
  return { baseUrl: baseUrl.replace(/\/$/, ""), dataDir, ...(values.has("--secret") ? { secret: values.get("--secret")! } : {}), ...(values.has("--stack") ? { stackUrl: values.get("--stack")! } : {}), ...(values.has("--searxng") ? { searxngUrl: values.get("--searxng")! } : {}), ...(noPlace ? { homePlace: null } : {}) };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await seedDemoHousehold(parseArgs(process.argv.slice(2)))));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
