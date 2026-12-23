import { expect, test } from "bun:test";
import { Hono } from "hono";
import { __setHubRssForTests, perfMinuteLine, slowRequestMiddleware } from "@/lib/perfWatch";

test("the minute line carries memory, api and coding counts, in-flight coding requests and the busiest routes, then resets", async () => {
  const app = new Hono();
  app.use("*", slowRequestMiddleware);
  app.get("/api/ping", (c) => c.text("ok"));
  app.get("/code/v1/slow", async (c) => { await new Promise((d) => setTimeout(d, 30)); return c.text("ok"); });
  perfMinuteLine();
  __setHubRssForTests(3 * 1024 * 1024 * 1024);
  try {
    await Promise.all([app.request("/api/ping"), app.request("/api/ping"), app.request("/code/v1/slow")]);
    const line = perfMinuteLine();
    expect(line).toContain("hub memory 3072 MB");
    expect(line).toContain("2 api, 1 code");
    expect(line).toContain("coding in flight 0");
    expect(line).toContain("/api/ping 2");
    expect(perfMinuteLine()).toContain("0 api, 0 code");
  } finally { __setHubRssForTests(null); }
});
