import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { app } from "@/app";
import { db } from "@/db";
import { scheduledJobs } from "@/db/schema";
import { runDueJobs } from "@/lib/scheduler";
import { acquireTurnLease, __resetTurnActivityForTests, __setTurnActivityClockForTests } from "@/lib/turnActivity";
import { resetDb } from "./reset-db";

describe("background work waits for household activity", () => {
  let clock = 1_000_000;
  beforeEach(() => {
    resetDb();
    clock = 1_000_000;
    __setTurnActivityClockForTests(() => clock);
  });
  afterEach(() => __resetTurnActivityForTests());

  test("leaves deferrable work due during the window, then runs it; critical reminders still run", async () => {
    const when = new Date(clock - 1_000).toISOString();
    const add = (id: string, job: string) => db.insert(scheduledJobs).values({ id, kind: "core", packageId: "core", job, inputs: "{}", when, recurring: false, nextRunAt: when, status: "pending", createdAt: when }).run();
    add("heavy", "memory.judge");
    add("reminder", "reminders.fire");
    const lease = acquireTurnLease(); lease.engage(); lease.release();
    clock += 30_000;
    const ran: string[] = [];
    await runDueJobs(async () => ({ ok: true, value: { actions: [] } }), new Date(clock), { "memory.judge": () => { ran.push("heavy"); }, "reminders.fire": () => { ran.push("reminder"); } });
    expect(ran).toEqual(["reminder"]);
    expect(db.select().from(scheduledJobs).all().find((row) => row.id === "heavy")?.status).toBe("pending");
    clock += 61_000;
    await runDueJobs(async () => ({ ok: true, value: { actions: [] } }), new Date(clock), { "memory.judge": () => { ran.push("heavy"); } });
    expect(ran).toContain("heavy");
  });

  test("local read-only route returns only busy", async () => {
    const lease = acquireTurnLease(); lease.engage();
    const request = () => app.request("http://localhost/api/background/busy", {}, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
    expect(await (await request()).json()).toEqual({ busy: true });
    lease.release();
    clock += 91_000;
    expect(await (await request()).json()).toEqual({ busy: false });
  });

  test("refuses loopback requests carrying forwarding headers", async () => {
    const names = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip", "tailscale-user-login", "tailscale-user-name", "tailscale-tailnet"];
    for (const name of names) {
      const response = await app.request("http://localhost/api/background/busy", { headers: { [name]: "proxy-value" } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
      expect(response.status).toBe(403);
    }
    const direct = await app.request("http://localhost/api/background/busy", {}, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
    expect(direct.status).toBe(200);
  });

  test("delivers held notifications during a household turn", async () => {
    const when = new Date(clock - 1_000).toISOString();
    db.insert(scheduledJobs).values({ id: "held-delivery", kind: "core", packageId: "core", job: "notifications.deliver_held", inputs: "{}", when, recurring: false, nextRunAt: when, status: "pending", createdAt: when }).run();
    const lease = acquireTurnLease(); lease.engage(); lease.release();
    clock += 30_000;
    let delivered = 0;
    const result = await runDueJobs(async () => ({ ok: true, value: { actions: [] } }), new Date(clock), { "notifications.deliver_held": () => { delivered++; } });
    expect(result.errors).toBe(0);
    expect(delivered).toBe(1);
    expect(db.select().from(scheduledJobs).all().find((row) => row.id === "held-delivery")?.status).toBe("done");
  });
});
