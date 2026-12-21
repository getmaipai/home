import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { app } from "@/app";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { __resetComputersForTests, createPairingCode, pairComputer, reportComputer } from "@/lib/codingComputers";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { setValue } from "@/lib/settings";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
let home: ReturnType<typeof Bun.serve> | null = null;
beforeEach(() => { rig = startRig(); __resetComputersForTests(); __resetRateLimiterForTests(); });
afterEach(() => { home?.stop(true); home = null; __resetComputersForTests(); rig.restore(); });

const cookieFor = (id: string) => {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  return `session=${token}`;
};
const call = (id: string, path: string, body: unknown) => app.request(`https://localhost${path}`, { method: "POST", headers: { host: "localhost", cookie: cookieFor(id), "content-type": "application/json" }, body: JSON.stringify(body) }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });

describe("written rules on computer grants", () => {
  test("block refuses the explicit grant press and ask permits that press", async () => {
    const boss = owner();
    const { code } = createPairingCode(boss);
    const paired = pairComputer({ code, name: "Studio", platform: "macos" })!;
    reportComputer(paired.computer_id, { folders: ["site"], hubHost: false });
    const save = (sentence: string) => {
      const rule = parsePlainRule(sentence);
      expect(rule).not.toBeNull();
      expect(setValue(boss, `person:${boss.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...rule!, words: sentence }])).ok).toBe(true);
    };
    const submit = () => call(boss.id, `/api/code/computers/${paired.computer_id}/access`, { person_id: boss.id, level: "folders", folders: ["site"] });

    save("never approve computer grants");
    expect((await submit()).status).toBe(403);
    save("ask me before approving computer grants");
    expect((await submit()).status).toBe(201);
  });
});
