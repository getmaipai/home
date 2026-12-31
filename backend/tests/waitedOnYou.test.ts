// STEER-02: every approval and question waiting on someone says how long it has waited, in plain words, worked out by the hub.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { approvals, conversations } from "@/db/schema";
import { setPendingAsk } from "@/lib/conversationHistory";
import { waitedFor } from "@/lib/waitedFor";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const HOUR = 3_600_000;

test("waitedFor words under a minute, minutes, hours and days", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  expect(waitedFor(ago(20_000), now)).toBe("less than a minute");
  expect(waitedFor(ago(60_000), now)).toBe("1 minute");
  expect(waitedFor(ago(5 * 60_000), now)).toBe("5 minutes");
  expect(waitedFor(ago(3 * HOUR + 10 * 60_000), now)).toBe("3 hours");
  expect(waitedFor(ago(49 * HOUR), now)).toBe("2 days");
  expect(waitedFor("not a time", now)).toBeNull();
});

test("a question waiting in a chat reaches the Activity list with how long it has waited", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const conversation = (await (await owner.post("/api/conversations", { surface: "chat" })).json()) as { id: string };
  setPendingAsk(conversation.id, { kind: "confirm", prompt: "Lock the doors?", packageId: "lock-doors", args: {}, turnId: "turn-1" });
  const then = new Date(Date.now() - 3 * HOUR - 60_000).toISOString();
  db.update(conversations).set({ updatedAt: then }).where(eq(conversations.id, conversation.id)).run();
  const list = (await (await owner.request("/api/activity")).json()) as { items: Array<{ kind?: string; waited?: string }> };
  expect(list.items.find((row) => row.kind === "chat_ask")?.waited).toBe("Waiting 3 hours");
});

// PREP-44: the web opens web chats only, so a question waiting in a robot's chat is answered at the robot and never listed with an Open that fails.
test("a question waiting in a robot's chat is not listed, since the web cannot open that chat", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const conversation = (await (await owner.post("/api/conversations", { surface: "chat" })).json()) as { id: string };
  setPendingAsk(conversation.id, { kind: "confirm", prompt: "Read a bedtime story?", packageId: "bedtime-storybook", args: {}, turnId: "turn-1" });
  db.update(conversations).set({ surface: "robot" }).where(eq(conversations.id, conversation.id)).run();
  const list = (await (await owner.request("/api/activity")).json()) as { items: Array<{ kind?: string }> };
  expect(list.items.find((row) => row.kind === "chat_ask")).toBeUndefined();
  const jobs = (await (await owner.request("/api/jobs")).json()) as Array<{ kind: string }>;
  expect(jobs.find((row) => row.kind === "chat_ask")).toBeUndefined();
});

test("a pending household approval says how long it has waited; a decided one does not", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const child = (await (await owner.post("/api/people", { displayName: "Bramble", role: "child" })).json()) as { id: string };
  const childClient = new TestClient();
  await childClient.post("/api/auth/select", { personId: child.id });
  const made = (await (await childClient.post("/api/approvals", { kind: "install_package", details: { packageName: "videos" } })).json()) as { id: string };
  db.update(approvals).set({ createdAt: new Date(Date.now() - 2 * 24 * HOUR - HOUR).toISOString() }).where(eq(approvals.id, made.id)).run();
  const pending = (await (await owner.request("/api/approvals?status=pending")).json()) as Array<{ id: string; waited?: string }>;
  expect(pending.find((row) => row.id === made.id)?.waited).toBe("Waiting 2 days");
  await owner.post(`/api/approvals/${made.id}/approve`, {});
  const all = (await (await owner.request("/api/approvals")).json()) as Array<{ id: string; waited?: string }>;
  expect(all.find((row) => row.id === made.id)?.waited).toBeUndefined();
});
