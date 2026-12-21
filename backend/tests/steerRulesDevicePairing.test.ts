import { describe, expect, test, beforeEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetQuickConnectForTests } from "@/lib/quickConnect";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import type { DeviceState } from "@/lib/deviceStates";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { setValue } from "@/lib/settings";

beforeEach(() => {
  resetDb();
  __resetQuickConnectForTests();
  __resetRateLimiterForTests();
});

describe("written rules on device pairing", () => {
  test("written pairing block refuses the human approval and written ask permits that explicit press", async () => {
    const phone = new TestClient();
    const setup = await phone.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const { person } = await setup.json() as { person: { id: string } };
    const save = async (sentence: string) => {
      const rule = parsePlainRule(sentence);
      expect(rule).not.toBeNull();
      expect(setValue(person as never, `person:${person.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...rule!, words: sentence }])).ok).toBe(true);
      return undefined;
    };
    const tv = new TestClient();
    const { code, poll_token } = await tv.post("/api/auth/quick-connect/code", { label: "Living room TV", kind: "tv" }).then((r) => r.json() as Promise<{ code: string; poll_token: string }>);

    save("never pair devices");
    expect((await phone.post("/api/auth/quick-connect/approve", { code })).status).toBe(403);
    expect(await (await tv.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`)).json()).toEqual({ status: "pending" });

    save("ask me before pairing devices");
    expect((await phone.post("/api/auth/quick-connect/approve", { code })).status).toBe(200);
    expect((await tv.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`)).status).toBe(200);
  });
});
