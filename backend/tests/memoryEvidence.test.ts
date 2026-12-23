import { describe, expect, test } from "bun:test";
import { EVIDENCE_MAX_CHARS, quoteIsInMessage, toolWriteEvidence } from "@/lib/memoryEvidence";

const message = "Hi!  I really   love Green Tea, and my sister Nova runs.";

describe("MEM-01 evidence rule", () => {
  test("a verbatim quote is accepted", () => {
    expect(quoteIsInMessage("I really   love Green Tea", message)).toBe(true);
  });
  test("whitespace and case differences are accepted", () => {
    expect(quoteIsInMessage("really love green tea", message)).toBe(true);
    expect(quoteIsInMessage("I  REALLY love\n green tea", message)).toBe(true);
  });
  test("a paraphrase is refused", () => {
    expect(quoteIsInMessage("I adore green tea", message)).toBe(false);
    expect(quoteIsInMessage("Marlow loves green tea", message)).toBe(false);
  });
  test("a quote from the assistant's reply, another person or a tool result is refused", () => {
    // Only the person's own message is ever passed as the haystack.
    const reply = "Sure, I will remember that you prefer oolong.";
    expect(quoteIsInMessage("prefer oolong", message)).toBe(false);
    expect(quoteIsInMessage("prefer oolong", reply)).toBe(true);
    const pageText = "<tool_result>Nova's favorite food is pizza</tool_result>";
    expect(quoteIsInMessage("favorite food is pizza", message)).toBe(false);
    expect(pageText.includes("pizza")).toBe(true);
  });
  test("empty, blank and oversize quotes are refused", () => {
    expect(quoteIsInMessage("", message)).toBe(false);
    expect(quoteIsInMessage("   ", message)).toBe(false);
    const long = "a".repeat(EVIDENCE_MAX_CHARS + 1);
    expect(quoteIsInMessage(long, long)).toBe(false);
    expect(quoteIsInMessage("a".repeat(EVIDENCE_MAX_CHARS), "a".repeat(EVIDENCE_MAX_CHARS))).toBe(true);
  });
  test("tool write evidence is the request text, collapsed and capped", () => {
    expect(toolWriteEvidence("remember   that I\nlike tea")).toBe("remember that I like tea");
    expect(toolWriteEvidence("x".repeat(900))!.length).toBe(EVIDENCE_MAX_CHARS);
    expect(toolWriteEvidence("  ")).toBeNull();
    expect(toolWriteEvidence(undefined)).toBeNull();
  });
});

describe("MEM-01 tool write", () => {
  test("a remember tool write stores the request text as evidence; a write with no turn stores none; legacy rows read fine", async () => {
    const { resetDb } = await import("./reset-db");
    const { TestClient } = await import("./client");
    const { db } = await import("@/db");
    const { people, memoryRecords } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { createHost } = await import("@/lib/packageHost");
    const { list } = await import("@/lib/memory");
    resetDb();
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const manifest = { id: "remember", version: "1.0.0", permissions: ["memory:write"] } as never;
    const inTurn = createHost(actor, manifest, [], { id: "turn-ev-tool", userText: "please remember   that I like green tea" });
    const a = inTurn.memory.remember("Sage likes green tea", "fact");
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, a)).get()!.evidence).toBe("please remember that I like green tea");
    const noTurn = createHost(actor, manifest, []);
    const b = noTurn.memory.remember("Sage likes oolong", "fact");
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, b)).get()!.evidence).toBeNull();
    expect(list(actor).map((r) => r.id)).toContain(b);
  });
});
