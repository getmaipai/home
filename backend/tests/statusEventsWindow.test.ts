// UI-SPEED-02: the status apps read asks the database only for the events its ninety-day history can use.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { statusEvents } from "@/db/schema";
import { buildAppHistory } from "@/lib/statusApps";
import { statusEventsForHistory } from "@/lib/statusHistory";
import { resetDb } from "./reset-db";

const now = new Date("2027-01-02T12:00:00.000Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
let n = 0;
const add = (component: string, state: "operational" | "degraded" | "outage" | "maintenance", at: string) =>
  db.insert(statusEvents).values({ id: `sev-test-${n += 1}`, component: component as never, state, at, source: "sample", detail: null, hlc: `test-${n}` }).run();

beforeEach(() => { resetDb(); db.delete(statusEvents).run(); });

describe("statusEventsForHistory", () => {
  test("returns the window's events plus each part's last event before it, and nothing older", () => {
    add("chat", "operational", daysAgo(400));
    add("chat", "outage", daysAgo(200));
    add("chat", "operational", daysAgo(120));
    add("chat", "outage", daysAgo(10));
    add("chat", "operational", daysAgo(9));
    add("hub", "outage", daysAgo(300));
    add("voice", "degraded", daysAgo(3));
    const rows = statusEventsForHistory(now).map((row) => `${row.component} ${row.state} ${row.at}`).sort();
    expect(rows).toEqual([
      `chat operational ${daysAgo(120)}`, `chat outage ${daysAgo(10)}`, `chat operational ${daysAgo(9)}`,
      `hub outage ${daysAgo(300)}`, `voice degraded ${daysAgo(3)}`,
    ].sort());
  });

  test("the history built from it is the same as from every event", () => {
    add("chat", "outage", daysAgo(200));
    add("chat", "operational", daysAgo(120));
    add("chat", "outage", daysAgo(95));
    add("chat", "operational", daysAgo(80));
    add("chat", "degraded", daysAgo(2));
    add("hub", "operational", daysAgo(300));
    const needs = [{ kind: "engine" as const, id: "chat", name: "Chat", purpose: "Answers", required: true }, { kind: "engine" as const, id: "hub", name: "Home", purpose: "Runs", required: true }];
    const all = db.select({ component: statusEvents.component, state: statusEvents.state, at: statusEvents.at }).from(statusEvents).all();
    expect(buildAppHistory(needs as never, statusEventsForHistory(now), now)).toEqual(buildAppHistory(needs as never, all, now));
  });
});
