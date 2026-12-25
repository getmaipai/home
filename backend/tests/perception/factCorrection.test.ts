// PM-R4: a spoken correction replaces the fact a robot heard before, and keeps the old one as superseded. Synthetic data only.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { parseCorrection, correctHeardFact } from "@/lib/perception/factCorrection";
import { rememberForSpeaker } from "@/lib/perception/personMemory";
import { saysSomethingLasting } from "@/lib/perception/heardFact";
import type { PersonRow } from "@/types";

let owner: PersonRow;
const AT = "2026-12-24T12:00:00.000Z";
const heardRows = () => db.select().from(memoryRecords).all().filter((row) => row.source.startsWith("perception:heard:"));

beforeEach(async () => {
  resetDb();
  expect((await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
});

describe("parseCorrection", () => {
  test("names the right and the wrong thing", () => {
    expect(parseCorrection("No, I like pizza, not pasta.")).toEqual({ right: "I like pizza", wrong: "pasta" });
  });
  test("'actually' alone has no wrong part", () => {
    expect(parseCorrection("Actually I work nights")).toEqual({ right: "I work nights", wrong: null });
  });
  test("a plain fact and a question are not corrections", () => {
    expect(parseCorrection("I like pizza")).toBeNull();
    expect(parseCorrection("No, what time is it?")).toBeNull();
  });
  test("a correction line counts as a lasting line", () => {
    expect(saysSomethingLasting("No, I like pizza, not pasta.")).toBe(true);
  });
});

describe("correctHeardFact", () => {
  test("retires the old fact and keeps the new one", () => {
    expect(rememberForSpeaker({ personId: owner.id, confidence: 0.9 }, null, { text: "I like pasta", at: AT })).toEqual({ written: true });
    expect(correctHeardFact({ personId: owner.id, confidence: 0.9 }, null, { text: "No, I like pizza, not pasta.", at: AT })).toEqual({ corrected: true });
    const rows = heardRows();
    const old = rows.find((row) => row.text === "I like pasta")!;
    const fresh = rows.find((row) => row.text === "I like pizza")!;
    expect(old.status).toBe("superseded");
    expect(fresh.status).toBe("active");
    expect(fresh.person).toBe(owner.id);
    expect(fresh.factConfidence).toBe(0.9);
  });
  test("a weak voice changes nothing", () => {
    rememberForSpeaker({ personId: owner.id, confidence: 0.9 }, null, { text: "I like pasta", at: AT });
    expect(correctHeardFact({ personId: owner.id, confidence: 0.5 }, null, { text: "No, I like pizza, not pasta.", at: AT })).toEqual({ corrected: false });
    expect(heardRows().filter((row) => row.status === "active").map((row) => row.text)).toEqual(["I like pasta"]);
  });
  test("with nothing to correct, the new line is kept as a plain fact", () => {
    expect(correctHeardFact({ personId: owner.id, confidence: 0.9 }, null, { text: "Actually I work nights", at: AT })).toEqual({ corrected: false });
    expect(heardRows().filter((row) => row.status === "active").map((row) => row.text)).toEqual(["I work nights"]);
  });
});
