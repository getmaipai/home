// PERCEPT-20 and PERCEPT-21 over one real hub process: an adult attaches a picture of a screen and asks what is on it, the hub offers and runs
// the investigate_screen tool. A frame the sorter calls a private screen has its text left unread and never reaches the outside; a television
// frame is read, and the words that leave the home are built by one builder. Stand-ins: the Stack sorts and reads pictures, describes them and
// answers the model, and a SearXNG instance records every query it is given. Everything else is the real hub.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

/** The title printed on the television frame, which is also what the stand-in reader says it reads there. */
const TITLE = "The Wandering Lighthouse";
/** Contact details drawn on both frames: an address and an account number, the two shapes the builder strips. */
const ADDRESS = "marlow@example.com";
const ACCOUNT = "4417 2233 901";
/** What the private frame carries and the television frame does not. */
const PRIVATE_LINE = "Account statement";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let ownerId = "";
let conversationId = "";
/** Every query the household web search was asked, in order. */
const queries: string[] = [];
/** Every time the picture reader was called: whether the frame looked like a television and the words it answered. */
const reads: Array<{ television: boolean; lines: string[] }> = [];

const textOf = (request: any) => JSON.stringify(request?.messages ?? "");

/** A television frame: dark picture, the title in large letters, a red bar under it and a season line beneath that. */
async function televisionFrame(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#101830"/>
    <text x="640" y="380" font-size="84" font-family="Helvetica" fill="white" text-anchor="middle">${TITLE}</text>
    <rect x="120" y="470" width="1040" height="14" fill="#cc3333"/>
    <text x="640" y="560" font-size="44" font-family="Helvetica" fill="#c9d6c2" text-anchor="middle">Season 3 episode four</text>
    <text x="640" y="630" font-size="36" font-family="Helvetica" fill="#8fa0b8" text-anchor="middle">${ADDRESS} ${ACCOUNT}</text></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer());
}

/** A private screen: a light document with an account line, the same contact details and nothing else. */
async function privateFrame(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#f7f7f4"/>
    <text x="120" y="180" font-size="64" font-family="Helvetica" fill="#1c1c1c">${PRIVATE_LINE}</text>
    <text x="120" y="300" font-size="48" font-family="Helvetica" fill="#333333">${ADDRESS}</text>
    <text x="120" y="400" font-size="48" font-family="Helvetica" fill="#333333">${ACCOUNT}</text>
    <rect x="120" y="470" width="700" height="6" fill="#dddddd"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer());
}

/** Whether a frame is the television one: only it carries the red bar under the title. Read at the middle of that bar. */
async function isTelevision(jpeg: Uint8Array): Promise<boolean> {
  const raw = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  const { width, channels } = raw.info;
  const at = (x: number, y: number) => {
    const i = (y * width + x) * channels;
    return [raw.data[i] ?? 0, raw.data[i + 1] ?? 0, raw.data[i + 2] ?? 0];
  };
  const [r, g, b] = at(Math.round(width / 2), Math.round((477 / 720) * raw.info.height)) as [number, number, number];
  return r > 140 && g < 130 && b < 130;
}

const imageOf = (request: any): string | null => {
  const found = /data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)/.exec(textOf(request));
  return found ? found[1]! : null;
};

/** The reply text of the newest tool message, as the model sees it. */
function lastToolReply(request: any): string | null {
  const tools = (request?.messages ?? []).filter((m: any) => m.role === "tool");
  const last = tools.at(-1);
  if (!last) return null;
  const content = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  const found = /"(?:reply|text)":"((?:[^"\\]|\\.)*)"/.exec(content);
  return found ? found[1]!.replace(/\\"/g, "\"").replace(/\\n/g, "\n") : null;
}

beforeAll(async () => {
  stack = new FakeStack(
    async (request) => {
      const messages: any[] = request?.messages ?? [];
      const whole = textOf(request);
      if (whole.includes("Find flat images that appear inside it")) return '{"boxes":[]}';
      if (whole.includes("You sort one picture")) {
        const b64 = imageOf(request);
        if (!b64) return "unsure";
        return (await isTelevision(new Uint8Array(Buffer.from(b64, "base64")))) ? "media" : "private";
      }
      if (whole.includes("You describe one picture")) return `A screen showing ${TITLE} with a season line under it.`;
      if (whole.includes("Say in at most 40 words what this video")) {
        const user = String([...messages].reverse().find((m: any) => m.role === "user")?.content ?? "");
        const ev = /Evidence:\n([^\n]*)/.exec(user)?.[1] ?? "";
        return JSON.stringify({ synopsis: ev ? `This looks like ${ev}.` : "I could not work out what this is." });
      }
      return lastToolReply(request) ?? "I am looking at the screen.";
    },
    async (path, req) => {
      // The chat role row carries the picture bound, so the hub sends stored pictures to the model itself.
      if (path.endsWith("/roles")) {
        return Response.json({ roles: [
          { id: "chat", label: "Chat", state: { state: "ready" }, model: { imageInput: true }, picture_tokens_max: 2560 },
          { id: "vision", label: "Vision", state: { state: "ready" }, model: { imageInput: true }, picture_tokens_max: 2560 },
        ] });
      }
      if (path.endsWith("/images/text/read")) {
        const form = await req.formData();
        const jpeg = new Uint8Array(await (form.get("image") as unknown as Blob).arrayBuffer());
        const television = await isTelevision(jpeg);
        const lines = television
          ? [TITLE, "Season 3 episode four", ADDRESS, ACCOUNT]
          : [PRIVATE_LINE, ADDRESS, ACCOUNT];
        reads.push({ television, lines });
        return Response.json({ lines: lines.map((text) => ({ text, box: [0, 0, 1, 1] })), language: "en" });
      }
      return undefined;
    },
    (request) => {
      const names = (request?.tools ?? []).map((t: any) => t.function?.name);
      if (!names.includes("investigate_screen")) return undefined;
      const messages: any[] = request?.messages ?? [];
      if (messages.some((m: any) => m.role === "tool")) return undefined;
      const said = JSON.stringify(messages.filter((m: any) => m.role === "user").slice(-1));
      if (!/what.s on|screen|watching|television/i.test(said)) return undefined;
      return [{ id: "call-1", type: "function", function: { name: "investigate_screen", arguments: "{}" } }];
    },
  );
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string; role?: string }>).find((p) => p.role === "owner")!.id;
  // The household web search stand-in: it records every query and answers with one result page of its own.
  const search = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: (req, server) => {
      const url = new URL(req.url);
      if (url.pathname !== "/search") return new Response("<html><body>guide</body></html>", { headers: { "content-type": "text/html" } });
      queries.push(url.searchParams.get("q") ?? "");
      return Response.json({ results: [{ title: `${TITLE} episode guide`, url: `http://127.0.0.1:${server.port}/guide`, content: "Season 3 aired in 2021." }] });
    },
  });
  for (const [scope, key, value] of [["household", "engines.stack.url", stack.url], ["household", "search.searxng_url", `http://127.0.0.1:${search.port}`], [`person:${ownerId}`, "chat.photo_uploads", true]] as const) {
    const set = await owner.put("/api/settings", { scope, key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
}, 240_000);

afterAll(async () => { await stack?.stop(); await home?.destroy(); });

/** Upload one picture on its own turn, then run the turn with it attached. Returns the reply the hub streamed. */
async function ask(text: string, picture: Uint8Array): Promise<string> {
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  const form = new FormData();
  form.append("file", new File([picture], "screen.jpg", { type: "image/jpeg" }));
  form.append("turn_id", turnId);
  if (conversationId) form.append("conversation_id", conversationId);
  const uploaded = await fetch(new URL("/api/attachments/upload", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
  const stored = (await uploaded.json()) as { conversation_id: string; image: { id: string; name: string; width: number; height: number; media_type: string } };
  conversationId = stored.conversation_id;
  // One person gets five turns at a time and half a token back every two seconds, so a busy run waits its turn instead of failing.
  let res = await owner.post("/api/turn", { surface: "chat", text, conversation_id: conversationId, turn_id: turnId, images: [stored.image] });
  for (let attempt = 0; res.status === 429 && attempt < 6; attempt++) {
    await Bun.sleep(2_100);
    res = await owner.post("/api/turn", { surface: "chat", text, conversation_id: conversationId, turn_id: turnId, images: [stored.image] });
  }
  const raw = await res.text();
  expect(res.status, raw).toBe(200);
  const events = raw.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as any);
  const done = events.find((e) => e.type === "done") ?? events.find((e) => e.reply !== undefined);
  if (!done) throw new Error("the turn ended without a reply: " + raw.slice(0, 2000));
  return String(done.value?.reply?.text ?? done.reply?.text ?? events.filter((e) => e.type === "delta").map((e) => e.text).join(""));
}

test("PERCEPT-20: a private screen is sorted first, its text left unread, and a television frame is read", async () => {
  const pathsBefore = stack.paths.length;
  const readBefore = reads.length;
  const privateReply = await ask("What is on the screen?", await privateFrame());
  const seen = stack.paths.slice(pathsBefore);
  expect(seen.some((p) => p.endsWith("/images/text/read")), "the private screen was never sent to the picture reader").toBe(false);
  expect(reads.slice(readBefore), "the picture reader answered for the private screen").toHaveLength(0);
  expect(privateReply, "the private screen was not answered as one it could not sort").toMatch(/could not tell|did not look into/i);
  for (const word of [PRIVATE_LINE, ADDRESS, ACCOUNT]) {
    expect(privateReply, `the private screen's ${word} reached the answer`).not.toContain(word);
  }

  const televisionPaths = stack.paths.length;
  const televisionReads = reads.length;
  const named = await ask("What is on the television?", await televisionFrame());
  expect(named, "the television frame was not named").toContain(TITLE);
  expect(stack.paths.slice(televisionPaths).some((p) => p.endsWith("/images/text/read")), "the television frame was never read").toBe(true);
  const read = reads.slice(televisionReads)[0];
  expect(read?.television, "the frame the reader saw was not the television one").toBe(true);
  expect(read?.lines ?? [], "the reader did not answer with the words on the frame").toContain(ADDRESS);
}, 300_000);

test("PERCEPT-21: one builder makes the query the outside search is given", async () => {
  const before = queries.length;
  const reply = await ask("Look into what is on the screen.", await televisionFrame());
  expect(reply.toLowerCase(), "the screen was not worked out").toMatch(/lighthouse|season|looks like/i);
  const asked = queries.slice(before);
  expect(asked.length, "the household web search was never asked").toBeGreaterThan(0);
  const query = asked.join(" ");
  expect(query, "the title words never left the home").toContain(TITLE);
  expect(query, "the season line never left the home").toContain("Season 3");
  expect(query, "the address left uncleaned").not.toContain("@example.com");
  expect(query, "the address left its own half behind").not.toContain("marlow");
  expect(query, "the account number left uncleaned").not.toContain("4417");
  expect(query, "the words went out twice or in two shapes").toBe(query.replace(/\s+/g, " ").trim());
}, 300_000);