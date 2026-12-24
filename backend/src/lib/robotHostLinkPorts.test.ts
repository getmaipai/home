import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { ensureLinkPorts, linkEnvironment, robotHostDataDir, type HostRecord } from "@/lib/robotHost";

const ids = ["device-linkporta", "device-linkportb"];
const record = (id: string, base: number): HostRecord => ({ deviceId: id, label: id, personId: "person-x", ports: { voice: base, avatar: base + 1, vision: base + 2 }, createdAt: "2026-12-24T00:00:00.000Z" });
afterAll(() => { for (const id of ids) rmSync(robotHostDataDir(id), { recursive: true, force: true }); });

test("two hosted robots get link ports that never repeat, and never repeat a brain port", async () => {
  const a = record(ids[0]!, 62901), b = record(ids[1]!, 62911);
  const first = await ensureLinkPorts(a);
  const second = await ensureLinkPorts(b);
  const all = [...Object.values(first), ...Object.values(second), ...Object.values(a.ports), ...Object.values(b.ports)];
  expect(new Set(all).size).toBe(all.length);
  for (const port of [...Object.values(first), ...Object.values(second)]) expect(port).toBeGreaterThanOrEqual(62900);
});

test("a host keeps the link ports it was given", async () => {
  const a = record(ids[0]!, 62921);
  const first = { ...(await ensureLinkPorts(a)) };
  expect(await ensureLinkPorts(a)).toEqual(first);
});

test("the program is told its own link ports through the environment", async () => {
  const a = record(ids[0]!, 62931);
  const ports = await ensureLinkPorts(a);
  expect(linkEnvironment(a)).toEqual({ MAIPAI_LINK_VOICE_PORT: String(ports.voice), MAIPAI_LINK_AVATAR_PORT: String(ports.avatar), MAIPAI_LINK_HTTP_PORT: String(ports.http), MAIPAI_STACKCHAN_AVATAR_ALIAS_PORT: "8766" });
  expect(linkEnvironment(record(ids[1]!, 62941))).toEqual({});
});
