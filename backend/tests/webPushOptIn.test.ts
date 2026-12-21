import { describe, expect, test } from "bun:test";
import { generateVapidKeys, webPushRequest, type WebPushSender } from "@/lib/webPush";

describe("closed browser push", () => {
  test("sends an empty body with VAPID and TTL only to an approved host", async () => {
    const captured: RequestInit[] = [];
    const send: WebPushSender = async (_url, init) => { captured.push(init); return new Response(null, { status: 201 }); };
    const keys = generateVapidKeys();
    const result = await webPushRequest({ endpoint: "https://fcm.googleapis.com/fcm/send/token", ...keys, expiresAt: null, now: 1_800_000_000_000 }, send);
    expect(result.status).toBe(201);
    expect(captured[0]?.body).toBeUndefined();
    expect(new Headers(captured[0]?.headers).get("ttl")).toBe("86400");
    expect(new Headers(captured[0]?.headers).get("authorization")).toStartWith("vapid t=");
  });

  test("refuses a subscription endpoint outside the push allowlist", async () => {
    let sent = false;
    const send: WebPushSender = async () => { sent = true; return new Response(null); };
    const keys = generateVapidKeys();
    await expect(webPushRequest({ endpoint: "https://attacker.example/send", ...keys, expiresAt: null, now: 0 }, send)).rejects.toThrow();
    expect(sent).toBe(false);
  });
});
