import { expect } from "bun:test";
import { TestClient } from "../client";

export async function childClient() {
  const owner = new TestClient();
  expect(
    (await owner.post("/api/auth/setup", {
      displayName: "atlas",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  const created = await owner.post("/api/people", {
    displayName: "sprout",
    role: "child",
    secret: "0000",
  });
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  const child = new TestClient();
  expect(
    (await child.post("/api/auth/verify-secret", {
      personId: id,
      secret: "0000",
    })).status,
  ).toBe(200);
  return child;
}
