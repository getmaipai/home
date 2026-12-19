import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { privacyConnections } from "@/lib/privacy";
import { VIRTUAL_TOOL_REGISTRY } from "@/lib/projects/tool";
import { toolOfferLabel, resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { loadManifestOnly } from "@/lib/plugins";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { resetDb } from "../reset-db";

beforeEach(() => resetDb());

describe("paperless offer", () => {
  test("registered as a conditional virtual tool and bundled package with the same gate", () => {
    const entry = VIRTUAL_TOOL_REGISTRY.find((tool) => tool.id === "paperless")!;
    expect(entry.offer).toEqual({ mode: "conditional", gate: "paperlessAllowed", bench_row: "paperless-tool", priority: 4 });
    const manifest = loadManifestOnly("paperless");
    expect(manifest.ok).toBe(true);
    if (manifest.ok) { expect(manifest.value.offer).toEqual(entry.offer); expect(toolOfferLabel(manifest.value, "enabled")).toBe("not offered: paperlessAllowed"); }
  });
  test("offer follows its gate", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    expect(withTurnToolGates(base, false).tools_offered).not.toContain("paperless");
    expect(withTurnToolGates(base, false, false, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, [], false, false, false, false, false, false, false, false, { paperlessOk: true }).tools_offered).toContain("paperless");
    expect(toolSpecFor("paperless")).toBeNull();
  });
});

test("paperless privacy row appears only with an enabled instance", () => {
  expect(privacyConnections().find((row) => row.id === "platform:paperless")).toBeUndefined();
  const stamp = "2026-11-06T00:00:00.000Z";
  db.insert(integrations).values({ id: "integ-paperless", type: "paperless", instance: "docs", label: "Docs", address: "http://example.com", credentialRef: "", options: "{}", enabled: true, deletedAt: null, provenance: "admin", createdAt: stamp, updatedAt: stamp, hlc: "1:0:testnode" }).run();
  const row = privacyConnections().find((item) => item.id === "platform:paperless");
  expect(row?.destination).toContain("LAN");
  expect(row?.what).toContain("Nothing leaves your home network");
  expect(row?.retention).toContain("keeps nothing");
});
