// DATA-LOCATION-01e: a feature that needs a folder on a missing drive answers
// "unavailable" with a plain reason, not a server error.
import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { answerError } from "@/app";
import { ClassUnavailableError } from "@/lib/classFolders";

const probe = new Hono();
probe.onError(answerError);
probe.get("/test-class-unavailable", () => {
  throw new ClassUnavailableError("projects", "/Volumes/Big/projects");
});

describe("a missing data folder", () => {
  test("answers unavailable with what to do", async () => {
    const res = await probe.request("/test-class-unavailable");
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("class-unavailable");
    expect(body.error).toContain("Reconnect the drive");
  });
});
