// A task goal is never routed by the words in it: "book", "buy", "order" or "choose" in a goal still gets the planned, reported path.
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

beforeEach(() => resetDb());

test("a goal that says book, buy, order or choose starts on the plan step like any other goal", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  for (const goal of ["Research which book to buy for my niece", "Order options for a standing desk and choose one", "Compare three ways to book a ferry to the island"]) {
    const res = await client.post("/api/errands", { goal });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(((await res.json()) as { step: string }).step).toBe("plan");
  }
});
