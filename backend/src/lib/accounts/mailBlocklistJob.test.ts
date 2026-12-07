// MAIL-ANALYZE-01 part D: the blocklist refresh is a Home job behind a household setting that is off by default.
import { describe, expect, test } from "bun:test";
import { MAIL_ANALYSIS_SETTINGS_KEYS, MAIL_BLOCKLIST_REFRESH_KEY } from "@/settings/mailAnalysisKeys";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { BLOCKLIST_CONSENT_LINE } from "./mailBlocklists";
import { blocklistDir, runBlocklistRefreshJob } from "./mailBlocklistJob";

describe("blocklist refresh job", () => {
  test("the setting exists, is off by default, and carries the plain consent line", () => {
    const key = MAIL_ANALYSIS_SETTINGS_KEYS.find((k) => k.key === MAIL_BLOCKLIST_REFRESH_KEY)!;
    expect(key.default).toBe(false);
    expect(key.help).toBe(BLOCKLIST_CONSENT_LINE);
    expect(getRegistryKey(MAIL_BLOCKLIST_REFRESH_KEY)?.default).toBe(false);
  });

  test("with the setting off the job does not fetch; with it on it refreshes into the data folder", async () => {
    const calls: { enabled: boolean; dir: string }[] = [];
    const refresh = async (o: { dir: string; enabled: boolean }) => { calls.push({ enabled: o.enabled, dir: o.dir }); return { status: o.enabled ? "ok" as const : "off" as const }; };
    expect((await runBlocklistRefreshJob({ enabled: () => false, refresh: refresh as never })).status).toBe("off");
    expect((await runBlocklistRefreshJob({ enabled: () => true, refresh: refresh as never })).status).toBe("ok");
    expect(calls.map((c) => c.enabled)).toEqual([false, true]);
    expect(calls[1]!.dir).toBe(blocklistDir());
    expect(blocklistDir()).toContain("mail-blocklists");
  });
});
