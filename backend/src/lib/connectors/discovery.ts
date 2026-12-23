// INTEG-P1: what is on the network right now, turned into cards a household member can confirm. Three sources feed one pending list:
// mDNS/zeroconf, SSDP and GDM. A source that throws or answers nothing counts as found nothing, never as a failure.
import dgram from "node:dgram";
import { and, eq, isNull } from "drizzle-orm";
import { Bonjour } from "bonjour-service";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { listDefinitions } from "@/lib/connectors/definitions/index";
import type { ConnectorDefinition } from "@/lib/connectors/definitions/types";
import type { Announce, GdmReply, SsdpReply, ZeroconfService } from "@/lib/connectors/definitions/types";
import type { ConnectorType } from "@/lib/connectors/instances";
import { updateAddressByUniqueId } from "@/lib/connectors/setup";

export type Card = { id: string; type: ConnectorType; uniqueId: string; label: string; address: string; version: string };
export type DiscoveryDeps = { zeroconf?: (serviceType: string) => Promise<ZeroconfService[]>; ssdp?: () => Promise<SsdpReply[]>; gdm?: () => Promise<GdmReply[]> };

const ZEROCONF_WINDOW_MS = 3_000;
const UDP_WINDOW_MS = 2_000;
const SSDP_GROUP = "239.255.255.250";
const SSDP_PORT = 1900;
const GDM_PORT = 32414;
const TIMER_EVERY_MS = 30 * 60_000;
const IGNORE_TYPE = "ignored_discovery";

let deps: DiscoveryDeps | null = null;
let cards: Card[] = [];
let timer: ReturnType<typeof setInterval> | null = null;

/** Test-only: swap the three sources for fakes, or pass null to go back to the real ones. */
export function __setDiscoveryDepsForTests(next: DiscoveryDeps | null): void { deps = next; }
/** Test-only: forget the pending cards and the sweep timer. */
export function __resetDiscoveryForTests(): void { cards = []; stopTimer(); }

const cardId = (type: ConnectorType, uniqueId: string): string => `${type}:${uniqueId}`;
const slugOf = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "card";
const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const optionText = (raw: string, key: string): string => {
  try { return textOf((JSON.parse(raw) as Record<string, unknown>)[key]); } catch { return ""; }
};

/** Every live row of a type, newest last. Ignored-card rows are excluded so they never look like instances. */
const liveRows = (type: string) => db.select().from(integrations).where(and(eq(integrations.type, type), isNull(integrations.deletedAt))).all();
const ignoredIds = (): Set<string> => new Set(liveRows(IGNORE_TYPE).map((row) => row.instance));

async function browseZeroconf(serviceType: string): Promise<ZeroconfService[]> {
  const found: ZeroconfService[] = [];
  const bonjour = new Bonjour();
  const browser = bonjour.find({ type: serviceType }, (svc) => {
    const txt = Object.fromEntries(Object.entries((svc.txt ?? {}) as Record<string, unknown>).map(([key, value]) => [key, String(value)]));
    found.push({ name: svc.name, host: svc.host, port: svc.port, addresses: svc.addresses ?? [], txt });
  });
  await new Promise<void>((resolve) => setTimeout(resolve, ZEROCONF_WINDOW_MS));
  browser.stop();
  bonjour.destroy();
  return found;
}

/** Sends one datagram and collects replies for `windowMs`. Any socket error resolves to whatever already arrived. */
async function udp(windowMs: number, message: string, target: { address: string; port: number }, broadcast = false): Promise<Array<{ address: string; text: string }>> {
  const replies: Array<{ address: string; text: string }> = [];
  const socket = dgram.createSocket("udp4");
  try {
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, windowMs);
      socket.on("message", (data, rinfo) => replies.push({ address: rinfo.address, text: data.toString() }));
      socket.on("error", done);
      if (broadcast) socket.setBroadcast(true);
      socket.send(message, target.port, target.address, (err) => { if (err) done(); });
    });
  } finally { socket.close(); }
  return replies;
}

async function searchSsdp(): Promise<SsdpReply[]> {
  const replies = await udp(UDP_WINDOW_MS, 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n', { address: SSDP_GROUP, port: SSDP_PORT });
  return replies.map(({ address, text }) => {
    const headers: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const split = line.indexOf(":");
      if (split > 0) headers[line.slice(0, split).trim().toLowerCase()] = line.slice(split + 1).trim();
    }
    return { usn: headers.usn ?? "", location: headers.location ?? "", server: headers.server ?? "", headers };
  }).filter((reply) => reply.usn !== "" || reply.location !== "");
}

async function searchGdm(): Promise<GdmReply[]> {
  const replies = await udp(UDP_WINDOW_MS, "M-SEARCH * HTTP/1.1\r\n\r\n", { address: "255.255.255.255", port: GDM_PORT }, true);
  return replies.map(({ address, text }) => {
    const fields: Record<string, string> = {};
    for (const line of text.split(/\r?\n/).slice(1)) {
      const split = line.indexOf(":");
      if (split > 0) fields[line.slice(0, split).trim()] = line.slice(split + 1).trim();
    }
    return { address, fields };
  }).filter((reply) => Object.keys(reply.fields).length > 0);
}

/** Runs every definition's own discovery entries and replaces the pending list with what answered. */
export async function runDiscovery(current: DiscoveryDeps = {}): Promise<Card[]> {
  // A test override wins over the caller's own deps, which win over the real source.
  const use: DiscoveryDeps = { zeroconf: deps?.zeroconf ?? current.zeroconf, ssdp: deps?.ssdp ?? current.ssdp, gdm: deps?.gdm ?? current.gdm };
  const byId = new Map<string, Card>();
  for (const definition of listDefinitions()) {
    for (const entry of definition.discovery) {
      const announces = await announcesFor(entry, use).catch(() => [] as Announce[]);
      for (const announce of announces) {
        const id = cardId(definition.type, announce.uniqueId);
        const rows = liveRows(definition.type);
        // Already connected: it is not a pending card any more, only an address that may have moved.
        const held = rows.find((row) => optionText(row.options, "unique_id") === announce.uniqueId);
        if (held) {
          if (held.address !== announce.address) updateAddressByUniqueId(definition.type, announce.uniqueId, announce.address);
          continue;
        }
        // One card per service: the later announce wins on address, so a moved hub shows its new address.
        byId.set(id, { id, type: definition.type, uniqueId: announce.uniqueId, label: announce.label, address: announce.address, version: announce.version });
      }
    }
  }
  const ignored = ignoredIds();
  cards = [...byId.values()].filter((card) => !ignored.has(slugOf(card.id)));
  return cards;
}

/** The pending cards, in the order they were found. */
export function listCards(): Card[] { return cards; }

/** Hides one pending card for good: it leaves the list and lands as an ignore row, so the next sweep skips it too. */
export function ignoreCard(id: string): boolean {
  const card = cards.find((item) => item.id === id);
  if (!card) return false;
  cards = cards.filter((item) => item.id !== id);
  const stamp = new Date().toISOString();
  db.insert(integrations).values({
    id: crypto.randomUUID(), type: IGNORE_TYPE, instance: slugOf(id), label: card.label, address: card.address, credentialRef: "",
    options: JSON.stringify({ unique_id: card.uniqueId, for_type: card.type }), enabled: false, deletedAt: null, provenance: "app", createdAt: stamp, updatedAt: stamp, hlc: nextHlc(),
  }).run();
  return true;
}

/** One definition's discovery entry through its own source, parsed to announces. A missing or throwing source yields nothing. */
async function announcesFor(entry: ConnectorDefinition["discovery"][number], use: DiscoveryDeps): Promise<Announce[]> {
  if (entry.kind === "zeroconf") return (await (use.zeroconf ?? browseZeroconf)(entry.serviceType)).map(entry.parse).filter((item): item is Announce => item !== null);
  if (entry.kind === "ssdp") return (await (use.ssdp ?? searchSsdp)()).map(entry.match).filter((item): item is Announce => item !== null);
  if (entry.kind === "gdm") return (await (use.gdm ?? searchGdm)()).map(entry.parse).filter((item): item is Announce => item !== null);
  return [];
}

const stopTimer = (): void => { if (timer) clearInterval(timer); timer = null; };

/** Sweeps now and then every half hour. Under test, or with the multi-hub opt-out set, it does nothing. */
export function startDiscoveryTimer(): () => void {
  if (process.env.NODE_ENV === "test" || process.env.MAIPAI_TEST_ALLOW_MULTIPLE_HUBS) return () => {};
  stopTimer();
  void runDiscovery().catch(() => undefined);
  timer = setInterval(() => { void runDiscovery().catch(() => undefined); }, TIMER_EVERY_MS);
  timer.unref?.();
  return stopTimer;
}