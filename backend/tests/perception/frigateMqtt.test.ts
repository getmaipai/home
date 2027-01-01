// RECOG-03: Frigate events over MQTT feed recognize(), with an in-process broker.
import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import aedes from "aedes";
import net from "node:net";
import mqtt from "mqtt";
import sharp from "sharp";
import { createFrigateIngest, startFrigateIngestFromSettings } from "@/lib/perception/frigateMqtt";
import { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

async function broker() {
  const engine = new aedes();
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); engine.handle(socket); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `mqtt://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const publisher = mqtt.connect(url, { clientId: "test-publisher" });
  await new Promise<void>((resolve) => publisher.on("connect", () => resolve()));
  cleanups.push(async () => {
    publisher.end(true);
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => engine.close(() => r()));
    await new Promise<void>((r) => server.close(() => r()));
  });
  // Bound first: the mDNS guard (mdnsPublishHostGuard) reads every dotted publish call, and MQTT has no host option.
  const sendMqtt = publisher.publish.bind(publisher);
  const send = (topic: string, body: unknown) => sendMqtt(topic, typeof body === "string" ? body : JSON.stringify(body));
  /** Drop every client connection except the publisher's, as a broker restart would. */
  const dropIngest = () => { for (const c of Object.values((engine as unknown as { clients: Record<string, { id: string; close(): void }> }).clients)) if (c.id !== "test-publisher") c.close(); };
  return { url, engine, send, dropIngest };
}

const event = (id: string, type: string, extra: object = {}) => ({ type, before: {}, after: { id, camera: "Front Door", label: "car", current_zones: [], entered_zones: [], top_score: 0.8, false_positive: false, start_time: 100, ...extra } });

async function setup(fetchEventsAfter: (s: number) => Promise<unknown[]> = async () => []) {
  const b = await broker();
  const requests: any[] = [];
  const picture = new Uint8Array(await sharp({ create: { width: 12, height: 12, channels: 3, background: "red" } }).jpeg().toBuffer());
  const ingest = createFrigateIngest({
    settings: () => ({ url: "http://192.0.2.10:5000", mqttUrl: b.url, login: "" }),
    fetchPicture: async () => picture,
    fetchEventsAfter,
    recognize: async (req: any) => {
      requests.push(req);
      return RecognitionResult.parse({ source_id: req.source_id, at: new Date().toISOString(), objects: [], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: 0, tiers: [], withheld: [] });
    },
  });
  cleanups.push(() => ingest.stop());
  ingest.start();
  await wait(300);
  return { ...b, ingest, requests };
}

test("a car event, then a plate update, then its end: two recognitions, the second with the plate", async () => {
  const x = await setup();
  x.send("frigate/events", event("e1", "new", { current_zones: ["driveway"] }));
  await wait();
  x.send("frigate/tracked_object_update", { type: "lpr", id: "e1", name: null, plate: "ABC1234", score: 0.91, camera: "Front Door", timestamp: 1, plate_box: [1, 2, 3, 4] });
  await wait(5300);
  x.send("frigate/events", event("e1", "end", { end_time: 200 }));
  await wait();
  expect(x.requests).toHaveLength(2);
  expect(x.requests[0].source_id).toBe("source-frigate-front-door");
  expect(x.requests[0].hints.zones).toEqual(["driveway"]);
  expect(x.requests[1].hints.plate.text).toBe("ABC1234");
  expect(x.ingest.recent()).toHaveLength(2);
}, 15_000);

test("ten quick updates for one person recognize at most twice", async () => {
  const x = await setup();
  x.send("frigate/events", event("p1", "new", { label: "person" }));
  for (let i = 1; i <= 10; i++) x.send("frigate/events", event("p1", "update", { label: "person", top_score: 0.8 + i * 0.02 }));
  await wait(5500);
  expect(x.requests.length).toBeGreaterThanOrEqual(1);
  expect(x.requests.length).toBeLessThanOrEqual(2);
}, 15_000);

test("false positives and malformed messages are dropped without a throw", async () => {
  const x = await setup();
  x.send("frigate/events", "not json");
  x.send("frigate/events", { nope: true });
  x.send("frigate/tracked_object_update", { type: "lpr" });
  x.send("frigate/events", event("f1", "new", { false_positive: true }));
  await wait();
  expect(x.requests).toHaveLength(0);
});

test("after the broker drops it, the ingest reconnects, catches up once and never publishes", async () => {
  let catches = 0;
  const x = await setup(async () => { catches++; return []; });
  const published: string[] = [];
  x.engine.on("publish", (packet: any, client: any) => { if (client && client.id !== "test-publisher") published.push(packet.topic); });
  x.send("frigate/events", event("e2", "new"));
  await wait();
  x.dropIngest();
  await wait(2500);
  expect(catches).toBe(1);
  expect(published).toHaveLength(0);
}, 15_000);

test("nothing is written to disk while events flow", async () => {
  const a = spyOn(fs, "writeFileSync"); const b = spyOn(fs.promises, "writeFile"); const c = spyOn(Bun, "write");
  cleanups.push(() => { a.mockRestore(); b.mockRestore(); c.mockRestore(); });
  const x = await setup();
  x.send("frigate/events", event("e3", "new", { current_zones: ["porch"] }));
  await wait();
  expect(x.requests).toHaveLength(1);
  expect(a).not.toHaveBeenCalled(); expect(b).not.toHaveBeenCalled(); expect(c).not.toHaveBeenCalled();
});

test("with no broker address nothing connects", async () => {
  let calls = 0;
  const stop = startFrigateIngestFromSettings({ settings: () => ({ url: "http://192.0.2.10:5000", mqttUrl: "" }), connect: (() => { calls++; throw new Error("must not connect"); }) as any });
  await stop();
  expect(calls).toBe(0);
});

// SHB-05: the feed tells the alert path whether the object moves and which area its camera is in, and on connect it marks
// what Frigate already tracks as told, so nothing that was there before a restart is announced.
test("each result carries motion and area, and what is in progress at connect is seeded, not announced", async () => {
  const b = await broker();
  const metas: Array<{ id: string; moving: boolean; area: string | null }> = [];
  const seeded: Array<Array<{ eventId: string; camera: string; area: string | null }>> = [];
  const ingest = createFrigateIngest({
    settings: () => ({ url: "http://192.0.2.10:5000", mqttUrl: b.url, login: "" }),
    fetchPicture: async () => new Uint8Array(),
    fetchEventsAfter: async () => [],
    recognize: async (req: any) => RecognitionResult.parse({ source_id: req.source_id, at: new Date().toISOString(), objects: [], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: 0, tiers: [], withheld: [] }),
    areaOf: (camera) => (camera === "Front Door" ? "driveway" : null),
    fetchInProgress: async () => [{ id: "old-1", camera: "Front Door" }, { id: 7, camera: "Front Door" }, { id: "old-2", camera: "Patio" }],
    seedRepeats: (events) => { seeded.push(events); },
    onResult: (_result, id, meta) => { metas.push({ id, ...meta }); },
  });
  cleanups.push(() => ingest.stop());
  ingest.start();
  await wait(300);
  expect(seeded).toEqual([[{ eventId: "old-1", camera: "Front Door", area: "driveway" }, { eventId: "old-2", camera: "Patio", area: null }]]);
  b.send("frigate/events", event("e1", "new"));
  await wait();
  b.send("frigate/events", event("e1", "update", { stationary: true, current_zones: ["driveway"] }));
  await wait(5300);
  expect(metas).toEqual([{ id: "e1", moving: true, area: "driveway" }, { id: "e1", moving: false, area: "driveway" }]);
}, 15000);
