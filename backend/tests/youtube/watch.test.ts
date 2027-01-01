import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "./relaySupport";
import { TestClient } from "../client";
beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
});
test("a child cannot request web video tracks", async () => {
  const child = await childClient();
  expect(
    (await child.get("/api/youtube/video/okvideo0001/signed/not-a-token"))
      .status,
  ).toBe(404);
});

test("children cannot save watch positions or change the household quality ceiling", async () => {
  const owner = new TestClient();
  expect(
    (await owner.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  const childRow = await owner.post("/api/people", {
    displayName: "Sprout",
    role: "child",
    secret: "0000",
  });
  const { id: childId } = (await childRow.json()) as { id: string };
  const child = new TestClient();
  expect(
    (await child.post("/api/auth/verify-secret", {
      personId: childId,
      secret: "0000",
    })).status,
  ).toBe(200);
  expect(
    (await child.post("/api/youtube/video/aaaaaaaaaaa/progress", {
      position_s: 40,
      duration_s: 200,
    })).status,
  ).toBe(404);

  const created = await owner.post("/api/people", {
    displayName: "Rover",
    role: "teen",
    secret: "0000",
  });
  const { id } = (await created.json()) as { id: string };
  const teen = new TestClient();
  expect(
    (await teen.post("/api/auth/verify-secret", {
      personId: id,
      secret: "0000",
    })).status,
  ).toBe(200);
  for (const minor of [child, teen]) {
    expect(
      (await minor.put("/api/settings", {
        scope: "household",
        key: "youtube.max_height",
        value: "2160",
      })).status,
    ).toBe(403);
  }
  expect(
    (await owner.put("/api/settings", {
      scope: "household",
      key: "youtube.max_height",
      value: "720",
    })).status,
  ).toBe(200);
});
