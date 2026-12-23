// Acceptance harness: the real hub (src/index.ts) as its own process on a throwaway data directory and a free port, driven over HTTP, with
// stand-ins for the outside world that speak the real protocols (Home Assistant's websocket). Nothing here imports the hub's code.
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BACKEND = join(import.meta.dir, "..", "..");

/** A time zone where the local hour is `hour` now, so "at night" can be tested without waiting for night. */
export function zoneWhereItIs(hour: number): string {
  // The fixed-offset zones cover every hour of the day, whatever time the test runs at (in these names the sign is reversed).
  const zones = ["UTC", ...Array.from({ length: 14 }, (_, i) => `Etc/GMT-${i + 1}`), ...Array.from({ length: 12 }, (_, i) => `Etc/GMT+${i + 1}`)];
  for (const zone of zones) {
    const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: zone }).format(new Date()));
    if (h === hour) return zone;
  }
  throw new Error(`no zone has local hour ${hour} now`);
}

/** A time zone where it is daytime now (local hour 9 to 18), so a test that needs the household awake never runs into quiet hours. */
export function zoneInDaytime(): string {
  for (const hour of [12, 13, 11, 14, 10, 15, 9, 16, 17, 18]) {
    try { return zoneWhereItIs(hour); } catch { /* try the next hour */ }
  }
  throw new Error("no zone has a daytime hour now");
}

async function freePort(): Promise<number> {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {}, open() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

/** One signed-in person's view of the hub: a cookie jar over fetch. */
export class Session {
  private cookie = "";
  constructor(private readonly base: string) {}
  async request(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (this.cookie) headers["cookie"] = this.cookie;
    const res = await fetch(new URL(path, this.base), {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"), headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    return res;
  }
  cookieHeader(): string { return this.cookie; }
  get(path: string) { return this.request(path, { method: "GET" }); }
  post(path: string, body: unknown = {}) { return this.request(path, { method: "POST", body }); }
  put(path: string, body: unknown = {}) { return this.request(path, { method: "PUT", body }); }
}

export class HomeProcess {
  readonly dataDir: string;
  readonly base: string;
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  readonly log: string[] = [];

  private constructor(dataDir: string, readonly port: number, private readonly env: Record<string, string>, private readonly backend: string) {
    this.dataDir = dataDir;
    this.base = `http://127.0.0.1:${port}`;
  }

  /** Start a hub on a fresh data directory (or the one given, to restart it) and wait until it answers. */
  static async boot(env: Record<string, string> = {}, dataDir?: string, backend: string = BACKEND): Promise<HomeProcess> {
    const home = new HomeProcess(dataDir ?? mkdtempSync(join(tmpdir(), "home-accept-")), await freePort(), env, backend);
    await home.start();
    return home;
  }

  private async start(): Promise<void> {
    this.proc = Bun.spawn(["bun", "run", "src/index.ts"], {
      cwd: this.backend, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, NODE_ENV: "development", MAIPAI_DATA_DIR: this.dataDir, PORT: String(this.port), MAIPAI_WYOMING_PORT: "off", ...this.env },
    });
    for (const stream of [this.proc.stdout, this.proc.stderr]) {
      void (async () => {
        const decoder = new TextDecoder();
        for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) this.log.push(decoder.decode(chunk));
      })();
    }
    const until = Date.now() + 90_000;
    while (Date.now() < until) {
      if (this.proc.exitCode !== null) throw new Error("the hub exited at start: " + this.log.join("").slice(-800));
      try { await fetch(this.base + "/api/auth/locale"); return; } catch { await Bun.sleep(300); }
    }
    throw new Error("the hub did not answer in 90 seconds: " + this.log.join("").slice(-800));
  }

  session(): Session { return new Session(this.base); }

  /** Stop the hub (its data stays) and start it again on the same data directory and port. */
  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  async stop(): Promise<void> {
    this.proc?.kill();
    await this.proc?.exited;
    this.proc = null;
  }

  async destroy(): Promise<void> {
    await this.stop();
    rmSync(this.dataDir, { recursive: true, force: true });
  }
}

/** Home Assistant's websocket as a sensor feed: auth, one subscription, and state changes the test pushes. */
export class FakeHomeAssistant {
  private sockets: Array<{ send(data: string): void }> = [];
  private readonly server: ReturnType<typeof Bun.serve>;
  subscribed = false;

  constructor() {
    const self = this;
    this.server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req, server) { return server.upgrade(req, { data: {} }) ? undefined : new Response("not home assistant", { status: 404 }); },
      websocket: {
        open(ws) { self.sockets.push(ws); ws.send(JSON.stringify({ type: "auth_required", ha_version: "2024.1.0" })); },
        message(ws, raw) {
          const frame = JSON.parse(String(raw)) as { type: string; id?: number };
          if (frame.type === "auth") ws.send(JSON.stringify({ type: "auth_ok", ha_version: "2024.1.0" }));
          else if (frame.type === "subscribe_events") { self.subscribed = true; ws.send(JSON.stringify({ id: frame.id, type: "result", success: true, result: null })); }
        },
        close(ws) { self.sockets = self.sockets.filter((s) => s !== ws); },
      },
    });
  }

  /** The address Home is told: "localhost" counts as a LAN address for it. */
  get url(): string { return `http://localhost:${this.server.port}`; }

  push(entityId: string, state: string): void {
    const frame = { id: 1, type: "event", event: { event_type: "state_changed", data: {
      entity_id: entityId, old_state: null, new_state: { entity_id: entityId, state, attributes: {} } } } };
    for (const socket of this.sockets) socket.send(JSON.stringify(frame));
  }

  stop(): void { this.server.stop(true); }
}

/** Pair a robot the way the agent does: ask for a code, an adult approves it, trade the device token for the robot's own session cookie. */
export async function pairRobot(home: HomeProcess, approver: Session, label = "Reachy"): Promise<{ session: Session; cookie: string; deviceToken: string }> {
  const code = (await (await fetch(home.base + "/api/auth/quick-connect/code", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label, kind: "robot", capabilities: ["mic", "speaker", "screen", "camera"] }) })).json()) as { code: string; poll_token: string };
  if (!code.code) throw new Error("no code: " + JSON.stringify(code));
  const approved = await approver.post("/api/auth/quick-connect/approve", { code: code.code });
  if (approved.status !== 200) throw new Error("approve failed: " + approved.status + " " + (await approved.text()));
  const polled = (await (await fetch(home.base + "/api/auth/quick-connect/poll?poll_token=" + code.poll_token)).json()) as { status: string; device_token: string };
  // The announced body has a camera and a microphone but no vendor login to rotate, like a robot Home hosts itself: a hosted robot carries
  // no_vendor_login on its device row (the hub never accepts that word from a robot's own announcement), so the row gets it here.
  const file = (readdirSync(home.dataDir, { recursive: true }) as string[]).find((name) => /\.(db|sqlite)$/.test(name))!;
  const db = new Database(join(home.dataDir, file));
  try {
    db.run("update devices set capabilities = json_insert(capabilities, '$[#]', 'no_vendor_login') where kind = 'robot' and name = ? and not exists (select 1 from json_each(devices.capabilities) where value = 'no_vendor_login')", [label]);
  } finally { db.close(); }
  const robot = home.session();
  const redeemed = await robot.post("/api/auth/devices/redeem", { token: polled.device_token });
  if (redeemed.status !== 200) throw new Error("redeem failed: " + redeemed.status + " " + (await redeemed.text()));
  return { session: robot, cookie: robot.cookieHeader(), deviceToken: polled.device_token };
}

/** A paired robot's voice socket: sends sound at 16 kHz in 20 ms frames in real time, as the robot's microphone does. */
export class VoiceSocket {
  readonly events: string[] = [];
  private ws!: WebSocket;
  private clock = 0;
  static async open(home: HomeProcess, cookie: string): Promise<VoiceSocket> {
    const v = new VoiceSocket();
    v.ws = new WebSocket(home.base.replace("http", "ws") + "/api/voice/duplex", { headers: { cookie } } as never);
    v.ws.binaryType = "arraybuffer";
    v.ws.onmessage = (m) => v.events.push(typeof m.data === "string" ? m.data : "audio");
    await new Promise((resolve, reject) => { v.ws.onopen = resolve as never; v.ws.onerror = reject as never; });
    return v;
  }
  /** A tone (speech stands in as loud sound) for `seconds`, then silence for `quiet` seconds. */
  async say(seconds: number, quiet = 1.4, hz = 300): Promise<void> {
    for (let n = 0; n < Math.round(seconds * 50) + Math.round(quiet * 50); n++) {
      const loud = n < Math.round(seconds * 50);
      const frame = new Int16Array(320);
      for (let i = 0; i < 320; i++) frame[i] = loud ? Math.round(9000 * Math.sin((2 * Math.PI * hz * (this.clock++)) / 16000)) : (this.clock++, 0);
      this.ws.send(frame);
      await Bun.sleep(20);
    }
  }
  close() { this.ws.close(); }
}
