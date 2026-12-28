import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { codingSandboxEnds } from "@/db/schema";
import { failed, owe, owed, owedFor, settled } from "@/lib/codingSandboxEnds";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); db.delete(codingSandboxEnds).run(); });
describe("sandbox ends the local coder owes", () => {
  test("a stop is kept, and a destroy replaces it", () => {
    owe("csess-aaaaaa", "stop"); expect(owedFor("csess-aaaaaa")!.action).toBe("stop");
    owe("csess-aaaaaa", "destroy"); expect(owedFor("csess-aaaaaa")!.action).toBe("destroy");
    expect(owed().length).toBe(1);
  });
  test("a stop never replaces a destroy", () => {
    owe("csess-aaaaaa", "destroy"); owe("csess-aaaaaa", "stop");
    expect(owedFor("csess-aaaaaa")!.action).toBe("destroy");
  });
  test("settled removes the row only when the action matches", () => {
    owe("csess-aaaaaa", "destroy");
    settled("csess-aaaaaa", "stop"); expect(owedFor("csess-aaaaaa")).not.toBeNull();
    settled("csess-aaaaaa", "destroy"); expect(owedFor("csess-aaaaaa")).toBeNull();
  });
  test("failed counts the attempt and keeps a short code only; a different action is ignored", () => {
    owe("csess-aaaaaa", "destroy");
    failed("csess-aaaaaa", "destroy", "sandbox_busy"); failed("csess-aaaaaa", "destroy", "no route to /Users/x/secret path");
    expect(owedFor("csess-aaaaaa")!.attempts).toBe(2);
    failed("csess-aaaaaa", "stop", "x"); expect(owedFor("csess-aaaaaa")!.attempts).toBe(2);
    const { sqlite } = require("@/db");
    expect(String(sqlite.query("select last_error from coding_sandbox_ends").get().last_error)).not.toContain("/");
  });
  test("the row has no foreign key, so a destroy outlives the session purge, and several sessions queue oldest first", async () => {
    owe("csess-bbbbbb", "stop"); await new Promise((r) => setTimeout(r, 5)); owe("csess-aaaaaa", "destroy");
    expect(owed().map((o) => o.sessionId)).toEqual(["csess-bbbbbb", "csess-aaaaaa"]);
  });
});
