// HL-05: web search runs on SearXNG by default, and the privacy table says truthfully that the words searched go on to the
// public engines the instance uses.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../../../tests/reset-db";
import { privacyConnections } from "@/lib/privacy";
import { webSourcesPicked } from "@/lib/retrieval/webSources";
import { setHouseholdSettingValue } from "@/lib/settings";

const row = () => privacyConnections().find((r) => r.id === "platform:searxng-search");

beforeEach(() => resetDb());

describe("SearXNG is the default web search", () => {
  test("a household that chose nothing, with its own SearXNG set, searches through SearXNG alone", () => {
    setHouseholdSettingValue("search.searxng_url", "http://192.168.1.30:8080");
    expect(webSourcesPicked()).toEqual(["searxng"]);
  });
});

describe("the SearXNG privacy row", () => {
  test("is listed while SearXNG is a picked source and says the words go on to the public engines", () => {
    setHouseholdSettingValue("search.web_sources", ["searxng"]);
    const entry = row();
    expect(entry).toBeDefined();
    expect(entry!.direction).toBe("outbound");
    expect(entry!.destination).toContain("public search engines");
    expect(entry!.what).toContain("the words searched");
    expect(entry!.what).toContain("Nothing else anyone in the house said or saved goes with it");
    expect(entry!.who).toContain("SearXNG");
    expect(entry!.optIn).toBe(true);
  });
  test("names the engines only as 'the engines your SearXNG is set to use', never a made-up list", () => {
    setHouseholdSettingValue("search.web_sources", ["searxng"]);
    expect(JSON.stringify(row())).not.toMatch(/google|bing|brave|yahoo/i);
  });
  test("is not listed once SearXNG is no longer a picked source", () => {
    setHouseholdSettingValue("search.web_sources", ["ddgs"]);
    expect(row()).toBeUndefined();
  });
});
