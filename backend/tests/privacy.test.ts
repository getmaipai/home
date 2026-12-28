import { describe, expect, test, beforeEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { privacyConnections, platformConnections, pluginConnections, offlinePluginNames } from "@/lib/privacy";
import { ROBOT_ASSETS } from "@/lib/robotAssets";
import { listPackageIds, loadPackage } from "@/lib/plugins";
import type { PrivacyConnection } from "@/wire";
import { __resetSettingsCacheForTests, setHouseholdSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { spyOn } from "bun:test";

describe("Shazam privacy row", () => {
  test("appears only while online naming and Shazam are enabled", async () => {
    expect(platformConnections().some((c) => c.id === "platform:music-identify-shazam")).toBe(true);
    const row = platformConnections().find((c) => c.id === "platform:music-identify-shazam")!;
    expect(row.destination).toBe("amp.shazam.com"); expect(row.what).toContain("never audio");
    setHouseholdSettingValue("music.identify.online", "off");
    __resetSettingsCacheForTests();
    expect(platformConnections().some((c) => c.id === "platform:music-identify-shazam")).toBe(false);
    setHouseholdSettingValue("music.identify.online", "on");
    __resetSettingsCacheForTests();
    const switchSpy = spyOn(await import("@/lib/music/identify"), "shazamEnabled").mockReturnValue(false);
    expect(platformConnections().some((c) => c.id === "platform:music-identify-shazam")).toBe(false);
    switchSpy.mockRestore();
  });
});

describe("Civitai privacy row and default", () => {
  test("off by default: no row; a stored on stays on and lists the row; a stored off hides it", () => {
    resetDb(); __resetSettingsCacheForTests();
    expect(getHouseholdSettingValue("generation.styles.civitai")).toBe(false);
    expect(platformConnections().some((c) => c.id === "platform:civitai-styles")).toBe(false);
    setHouseholdSettingValue("generation.styles.civitai", true);
    __resetSettingsCacheForTests();
    expect(getHouseholdSettingValue("generation.styles.civitai")).toBe(true);
    const found = platformConnections().find((c) => c.id === "platform:civitai-styles")!;
    expect(found.destination).toBe("civitai.com"); expect(found.when).toContain("admin");
    setHouseholdSettingValue("generation.styles.civitai", false);
    __resetSettingsCacheForTests();
    expect(platformConnections().some((c) => c.id === "platform:civitai-styles")).toBe(false);
  });
});

beforeEach(() => {
  resetDb();
});

async function signInAsOwner(client: TestClient) {
  await client.post("/api/auth/setup", { displayName: "Marlow", secret: "1234" });
}

// getmaipai/.github/CLAUDE.md > Privacy architecture: "every product
// keeps a user-tier privacy page with the what-leaves-the-house table:
// each outbound connection, when it happens, what it carries, and who
// receives it." These are the tests that keep that table honest as the
// product grows, which is the only thing that makes it worth having.
describe("the what-leaves-the-house table", () => {
  test("the Telegram row names reminder and alarm labels and times and says they are not encrypted", () => {
    setHouseholdSettingValue("notifications.telegram.bot_token", "test-token");
    const row = platformConnections().find((connection) => connection.id === "platform:telegram");
    expect(row?.what).toContain("Reminder and alarm labels and times are sent to Telegram");
    expect(row?.what).toContain("Telegram does not encrypt them");
  });

  test("every row answers all four questions the standard asks", () => {
    const rows = privacyConnections();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.destination.length).toBeGreaterThan(0);
      expect(row.when.length).toBeGreaterThan(0);
      expect(row.what.length).toBeGreaterThan(0);
      expect(row.who.length).toBeGreaterThan(0);
      expect(row.retention.length).toBeGreaterThan(0);
    }
  });

  test("row ids are unique, so no connection can hide behind another", () => {
    const ids = privacyConnections().map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  // The rule this enforces is the important one: a package cannot reach
  // the network without a `net:` permission, and a package with one has
  // to say where it goes. A new plugin that fetches something and forgets
  // to declare it fails here rather than silently going missing from the
  // family's privacy page.
  test("every bundled package with network permission declares where it goes", () => {
    for (const id of listPackageIds()) {
      const loaded = loadPackage(id);
      if (!loaded.ok) continue;
      const { manifest } = loaded.value;
      const reachesNetwork = (manifest.permissions ?? []).some((p) => p.startsWith("net:"));
      if (!reachesNetwork) continue;
      expect(
        (manifest.data_sources ?? []).length,
        `${manifest.id} has a net: permission but declares no data_sources`,
      ).toBeGreaterThan(0);
    }
  });

  test("a package that never leaves the house is named as such, not silently absent", () => {
    const offline = offlinePluginNames();
    // Remember and Recall are pure memory operations against the local
    // database. Joke, Trivia, Define and Weather all fetch, and all four
    // appear in the table above instead.
    expect(offline).toContain("Remember");
    expect(offline).toContain("Recall");
    const rowSources = new Set(pluginConnections().map((r) => r.source));
    for (const name of offline) expect(rowSources.has(name)).toBe(false);
  });

  test("the weather package's declared destination reaches the table intact", () => {
    const row = pluginConnections().find((r) => r.id === "weather:open-meteo");
    expect(row).toBeDefined();
    expect(row?.source).toBe("Weather");
    expect(row?.who).toBe("Open-Meteo");
    expect(row?.optIn).toBe(true);
  });

  test("book and place lookup manifest rows appear in the privacy list", () => {
    const rows = pluginConnections();
    expect(rows.find((r) => r.id === "book-lookup:loc")?.destination).toContain("www.loc.gov");
    expect(rows.find((r) => r.id === "place-lookup:osm")?.destination).toContain("nominatim.openstreetmap.org");
    expect(rows.find((r) => r.id === "book-lookup:loc")?.what).toContain("title or author");
    expect(rows.find((r) => r.id === "place-lookup:osm")?.what).toContain("place name");
  });

  test("trivia privacy credit comes from its catalog manifest", () => {
    const row = pluginConnections().find((r) => r.id === "trivia:opentdb");
    expect(row?.when).toContain("a child's questions come from a list stored at home");
    expect(row?.what).toContain("Question from the Open Trivia Database (CC BY-SA 4.0).");
  });

  test("the offline holiday package has no generated privacy connection row", () => {
    expect(pluginConnections().some((row) => row.id.startsWith("almanac-holiday:"))).toBe(false);
  });

  test("the remote engine row says chat pauses when it cannot be reached", () => {
    setHouseholdSettingValue("engines.stack.where", "another_computer");
    const row = privacyConnections().find((r) => r.id === "platform:engine-computer");
    expect(row).toBeDefined();
    expect(row!.what.toLowerCase()).toContain("paused when it cannot be reached");
    expect(row!.what.toLowerCase()).not.toContain("failure kind");
  });
});

// The hub's own downloads are the half nothing else declares, so these
// pin the two claims the page makes about them.
describe("the hub's own connections", () => {
  test("each names the host the downloader actually connects to", () => {
    const byId = new Map(platformConnections().map((r) => [r.id, r]));
    // Home no longer downloads chat weights or llama-server builds.
    expect(byId.has("platform:language-models")).toBe(false);
    expect(byId.has("platform:engine")).toBe(false);
    expect(byId.get("platform:wake-word-models")?.destination).toContain("github.com");
    expect(byId.get("platform:face-vision-models")?.destination).toContain("huggingface.co");
    expect(byId.get("platform:face-vision-models")?.destination).toContain("githubusercontent.com");
    expect(byId.get("platform:focal-crop-model")?.destination).toBe("huggingface.co");
    expect(byId.has("platform:text-embedding-model")).toBe(false);
    const answerImages = byId.get("platform:answer-images");
    expect(answerImages?.when).toContain("written answer");
    expect(answerImages?.what).toContain("cookies");
    expect(answerImages?.what).toContain("Wikipedia and Wikidata");
  });

  // ROBOT-UPDATES-01: the daily update check also reads MaiPai Bot's
  // releases when a robot is paired, the same unauthenticated call.
  test("the update check row says Home also reads MaiPai Bot's releases when a robot is paired", () => {
    const row = platformConnections().find((r) => r.id === "platform:update-check");
    expect(row?.destination).toBe("api.github.com");
    expect(row?.what).toContain("MaiPai Bot");
    expect(row?.what).toContain("robot is paired");
  });

  test("robot asset privacy destinations are generated from the pinned manifest URLs", () => {
    const expected = [...new Set(ROBOT_ASSETS.map((asset) => new URL(asset.source_url).hostname))].join(", ");
    const row = platformConnections().find((connection) => connection.id === "platform:robot-assets");
    expect(row?.destination).toBe(expected);
    expect(row?.who).toBe(expected);
  });

  test("the Bot release privacy row appears only when a release is pinned", async () => {
    const { __setBotReleaseForTests } = await import("@/lib/botRelease");
    const pin = { version: "1.0.0", repo: "getmaipai/bot", assets: { "darwin-arm64": { name: "bot.tar.gz", sha256: "abc" } }, signing_keys: [] };
    __setBotReleaseForTests({ pin });
    const row = platformConnections().find((connection) => connection.id === "platform:bot-release");
    expect(row?.destination).toBe("github.com, objects.githubusercontent.com");
    expect(row?.when).toBe("when you add your first StackChan");
    __setBotReleaseForTests({ pin: null });
  });

  test("Home declares no downloads for the deleted embedding and background engines", () => {
    const byId = new Map(platformConnections().map((r) => [r.id, r]));
    expect(byId.has("platform:background-model")).toBe(false);
    expect(byId.has("platform:text-embedding-model")).toBe(false);
  });

  // Home still downloads Silero for streaming speech endpointing. The
  // Stack owns speech recognition and lists its own model downloads.
  test("Home's voice-activity model download is listed", () => {
    const byId = new Map(platformConnections().map((r) => [r.id, r]));
    const row = byId.get("platform:stt-models");
    expect(row?.destination).toBe("raw.githubusercontent.com");
    expect(row?.when).toContain("cut speech into sentences");
    expect(row?.when).toContain("speech recognition runs on the Stack");
    expect(row?.what).not.toContain("Moonshine");
    expect(row?.what).not.toContain("recognition model");
  });

  test("the music model download is listed when a Stack is configured, and says nothing the house said leaves", () => {
    setHouseholdSettingValue("coding.enabled", true);
    const row = privacyConnections().find((r) => r.id === "platform:music-model-download");
    expect(row?.destination).toContain("Hugging Face");
    expect(row?.when).toContain("installs a song or sound model");
    expect(row?.what).toContain("Nothing anyone in the house said");
  });

  test("coding downloads and the inbound coding gateway appear when Coding is on", () => {
    setHouseholdSettingValue("coding.enabled", true);
    const rows = privacyConnections();
    const model = rows.find((row) => row.id === "platform:coding-model-download");
    const engine = rows.find((row) => row.id === "platform:coding-engine-download");
    const gateway = rows.find((row) => row.id === "platform:inbound-coding-gateway");
    expect(model?.destination).toContain("Hugging Face");
    expect(model?.when).toContain("coding model and its Splash draft");
    expect(model?.what).toContain("file request and your home's internet address");
    expect(model?.what).toContain("Nothing anyone in the house said");
    expect(engine?.destination).toBe("github.com");
    expect(engine?.when).toContain("once");
    expect(engine?.what).toContain("Nothing anyone in the house said");
    expect(gateway?.direction).toBe("inbound");
    expect(gateway?.when).toContain("personal Coding key");
    expect(gateway?.what).toContain("tailnet");
    expect(gateway?.what).toContain("revoke");
    expect(gateway?.what).toContain("Nothing is sent outward");
  });

  // REFERENCE-LIBRARY-01: the kiwix-tools binary download was a real
  // gap left by KIWIX-SIDECAR-01 (kiwix-serve itself sends nothing, but
  // installing it does), found while adding the row for this item's own
  // new download.
  test("kiwix-tools' own install download and reference-library downloads are both listed", () => {
    const byId = new Map(platformConnections().map((r) => [r.id, r]));
    expect(byId.get("platform:kiwix-tools")?.destination).toContain("download.kiwix.org");
    const library = byId.get("platform:reference-library");
    expect(library?.destination).toContain("library.kiwix.org");
    expect(library?.what).toContain("third-party download mirror");
  });

  test("Home declares no downloads for its deleted speech recognizer", () => {
    const ids = platformConnections().map((connection) => connection.id);
    expect(ids).not.toContain("platform:tts-program");
    expect(ids).not.toContain("platform:tts-model");
    expect(ids).not.toContain("platform:tts-voice-files");
    const row = platformConnections().find((connection) => connection.id === "platform:stt-models");
    expect(row).toBeDefined();
    expect(row?.what).not.toContain("Moonshine");
    expect(row?.what).not.toContain("recognition model");
  });

  // Session C step 8 (session-c-brain-and-voice.md): "listed on the
  // privacy page as inbound only" - the one row on this whole page that
  // describes a connection running the opposite direction from every
  // other row (something reaching INTO the hub, not the hub reaching
  // out), so it gets its own test that it says so plainly rather than
  // reading like an outbound row by accident.
  test("the inbound API/Wyoming row is present and honestly describes the reversed direction", () => {
    const row = privacyConnections().find((r) => r.id === "platform:inbound-api");
    expect(row).toBeDefined();
    expect(row!.destination.toLowerCase()).toContain("nothing leaves the house");
    expect(row!.what).toContain("token");
    expect(row!.what.toLowerCase()).toMatch(/inbound|reverse|reaches in|send text or audio to the hub/);
  });

  test("the Home Assistant row says mapped sensor changes stay on the LAN", () => {
    setHouseholdSettingValue("home.base_url", "http://homeassistant.local:8123");
    setHouseholdSettingValue("home.access_token", "test-token");
    const row = privacyConnections().find((r) => r.id === "platform:home-assistant-events");
    expect(row?.what).toContain("state changes for mapped devices");
    expect(row?.what).toContain("no sensor state is sent to a third party");
    expect(row?.what).toContain("Home Assistant is told the command and nothing about who asked");
    expect(row?.retention).toContain("never a device name or who asked");
    // SCHED-02: Home now creates automations there, in generic text, named only by an opaque code.
    expect(row?.what).toContain("schedules a light or scene");
    expect(row?.what).toContain("maipai_ plus a random code");
    expect(row?.what).toContain("nothing about who asked");
    expect(row?.retention).toContain("until the schedule is deleted in Home");
  });

  // PrivacyPage.tsx groups inbound rows under its own clearly-labeled
  // section, so a parent does not have to notice the reversed direction
  // buried in prose. A robot's local address-book request is also inbound.
  test("direction structurally marks inbound rows - every other row is outbound", () => {
    const rows = privacyConnections();
    const inbound = rows.filter((r) => r.direction === "inbound");
    expect(inbound.map((r) => r.id)).toEqual(["platform:robot-hub-endpoints", "platform:robot-people", "platform:robot-live-view", "platform:inbound-api", "platform:inbound-coding-gateway"]);
    for (const row of rows) {
      if (!inbound.includes(row)) expect(row.direction).toBe("outbound");
    }
  });

  test("none of them carries anything the family said or saved", () => {
    for (const row of platformConnections()) {
      if (["platform:searxng-search", "platform:ddgs-search", "platform:typed-search-sources", "platform:hosted-search"].includes(row.id)) {
        expect(row.what.toLowerCase()).toContain("title or product name");
        expect(row.what.toLowerCase()).toMatch(/never the sentence|no sentence/);
      } else expect(row.what.toLowerCase()).toMatch(/nothing anyone in the house said|no recording/);
    }
  });

  // The org's zero-phone-home rule, as a test rather than a promise: no
  // outbound connection may go to anything of ours.
  test("no connection anywhere in the table goes to a MaiPai-operated service", () => {
    for (const row of privacyConnections()) {
      expect(row.destination.toLowerCase()).not.toContain("getmaipai");
      expect(row.who.toLowerCase()).not.toContain("maipai");
    }
  });

  test("the once-a-minute internet check describes its DNS lookup and empty connection", () => {
    const row = platformConnections().find((r) => r.id === "platform:internet-probe");
    expect(row?.when).toContain("once a minute");
    expect(row?.what).toContain("DNS name lookup");
    expect(row?.what).toContain("empty TCP connection");
    expect(row?.destination).toContain("example.com");
    expect(row?.destination).toContain("1.1.1.1:443");
  });
});

describe("GET /api/privacy", () => {
  test("needs a signed-in person", async () => {
    const client = new TestClient();
    const res = await client.get("/api/privacy");
    expect(res.status).toBe(401);
  });

  // Deliberately any household member, not owner/admin: a promise only
  // an admin can check is not a promise to the family.
  test("serves the whole table to any signed-in household member", async () => {
    const client = new TestClient();
    await signInAsOwner(client);
    const res = await client.get("/api/privacy");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { connections: PrivacyConnection[]; offlinePlugins: string[] };
    expect(body.connections.length).toBe(privacyConnections().length);
    expect(body.connections.some((r) => r.sourceKind === "platform")).toBe(true);
    expect(body.connections.some((r) => r.sourceKind === "plugin")).toBe(true);
    expect(body.offlinePlugins.length).toBeGreaterThan(0);
  });
});

describe("the ddgs search row (SEARCH-DDGS-01)", () => {
  beforeEach(() => resetDb());
  const has = () => privacyConnections().some((r) => r.id === "platform:ddgs-search");
  test("listed only while the sidecar is set up and DuckDuckGo is picked", () => {
    delete process.env.MAIPAI_DDGS_URL;
    setHouseholdSettingValue("search.web_sources", ["searxng", "ddgs"]);
    expect(has()).toBe(false);
    process.env.MAIPAI_DDGS_URL = "http://127.0.0.1:8793";
    try {
      expect(has()).toBe(true);
      expect(privacyConnections().find((r) => r.id === "platform:ddgs-search")?.destination).toContain("duckduckgo.com");
      setHouseholdSettingValue("search.web_sources", ["searxng"]);
      expect(has()).toBe(false);
    } finally {
      delete process.env.MAIPAI_DDGS_URL;
    }
  });
});

describe("the news shelf row (KS-05)", () => {
  beforeEach(() => resetDb());
  const row = () => privacyConnections().find((r) => r.id === "platform:news-shelf-feeds");
  test("listed only for admin-added feeds while the shelf is on, naming the host", () => {
    expect(row()).toBeUndefined();
    setHouseholdSettingValue("news.feeds.adult", "https://feeds.example.com/news.xml");
    expect(row()?.destination).toBe("feeds.example.com");
    setHouseholdSettingValue("news.shelf.enabled", false);
    expect(row()).toBeUndefined();
  });
});

describe("git host rows (CODE-PR-02)", () => {
  const ids = ["git-host:token-check", "git-host:push", "git-host:pull-request", "git-host:checks"];
  const has = () => platformConnections().filter((r) => r.id.startsWith("git-host")).map((r) => r.id);
  test("no connection, no rows; an active GitHub and Gitea connection add four rows naming both hosts; revoking removes them", async () => {
    const { storeConnection, revokeGitConnection } = await import("@/lib/gitConnections");
    const { db } = await import("@/db"); const { people } = await import("@/db/schema"); const { newPersonId } = await import("@/lib/id"); const { nextHlc } = await import("@/lib/hlc");
    const id = newPersonId(); const at = new Date().toISOString();
    db.insert(people).values({ id, displayName: "Willow", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
    expect(has()).toEqual([]);
    const a = storeConnection(id, "github", "github.com", { account: "willow", expiresAt: null }, "tok-123456789", "test");
    storeConnection(id, "gitea", "git.example.com", { account: "willow", expiresAt: null }, "tok-123456789", "test");
    expect(has()).toEqual(ids);
    const checks = platformConnections().find((r) => r.id === "git-host:checks")!;
    expect(checks.destination).toBe("github.com, git.example.com"); expect(checks.what).toContain("Nothing anyone in the house said");
    expect(`${checks.when} ${checks.what}`).not.toMatch(/minute|Check again|button|press/i); // true today and after the watcher lands
    expect(JSON.stringify(platformConnections().filter((r) => r.id.startsWith("git-host")))).not.toContain("tok-123456789");
    revokeGitConnection(id, a.id);
    expect(platformConnections().find((r) => r.id === "git-host:push")!.destination).toBe("git.example.com");
  });
  test("a failing or expired connection reaches nothing and shows no row", async () => {
    const { storeConnection, markGitConnectionFailing } = await import("@/lib/gitConnections");
    const { db } = await import("@/db"); const { people } = await import("@/db/schema"); const { newPersonId } = await import("@/lib/id"); const { nextHlc } = await import("@/lib/hlc");
    const id = newPersonId(); const at = new Date().toISOString();
    db.insert(people).values({ id, displayName: "Willow", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
    const a = storeConnection(id, "github", "github.com", { account: "willow", expiresAt: null }, "tok-123456789", "test");
    markGitConnectionFailing(id, a.id); expect(has()).toEqual([]);
    storeConnection(id, "gitea", "git.example.com", { account: "willow", expiresAt: new Date(Date.now() - 1000).toISOString() }, "tok-123456789", "test"); expect(has()).toEqual([]);
  });
});
