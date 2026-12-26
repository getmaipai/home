// P2-T3: the credentials center is the one source for "this person set up this outside agent" (lib/codingAccounts.ts). Only ready or not is read, never a token.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { __setLoginProbeForTests, detectLogin, setApiKey } from "@/lib/codingAccounts";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

function person(role: "adult" | "teen" | "child" = "adult"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Willow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
beforeEach(() => { resetDb(); __setLoginProbeForTests(async () => ({ ran: true, exit: 0, out: JSON.stringify({ loggedIn: true }) })); });
afterEach(() => __setLoginProbeForTests(null));

describe("accountsCredentialCheck", () => {
  test("off by default: an adult with nothing set up has no outside worker; the local coder is always fine", () => {
    const a = person();
    for (const w of ["claude-code", "codex", "claude-api"] as const) expect(accountsCredentialCheck(a.id, w)).toBe(false);
    expect(accountsCredentialCheck(a.id, "local")).toBe(true);
  });
  test("a login that was checked and is ready turns Claude Code or Codex on; an unchecked login does not (and gets a background check)", async () => {
    const a = person();
    expect(accountsCredentialCheck(a.id, "codex")).toBe(false); // not checked yet, refresh starts
    await detectLogin(a, "codex", { fresh: true });
    expect(accountsCredentialCheck(a.id, "codex")).toBe(true);
    expect(accountsCredentialCheck(a.id, "claude-code")).toBe(false);
  });
  test("a login that is not signed in stays off", async () => {
    __setLoginProbeForTests(async () => ({ ran: true, exit: 1, out: JSON.stringify({ loggedIn: false }) }));
    const a = person(); await detectLogin(a, "claude_code", { fresh: true });
    expect(accountsCredentialCheck(a.id, "claude-code")).toBe(false);
  });
  test("the person's own Anthropic key turns the Claude API worker on, for that person only", () => {
    const a = person(); const b = person();
    expect(setApiKey(a, "anthropic", `sk-ant-${"a".repeat(40)}`).ok).toBe(true);
    expect(accountsCredentialCheck(a.id, "claude-api")).toBe(true);
    expect(accountsCredentialCheck(b.id, "claude-api")).toBe(false);
  });
  test("a teen or child never has one, whatever the computer's login says", async () => {
    const a = person(); await detectLogin(a, "codex", { fresh: true });
    for (const role of ["teen", "child"] as const) expect(accountsCredentialCheck(person(role).id, "codex")).toBe(false);
  });
  test("an unknown person is refused", () => { expect(accountsCredentialCheck("person-nobody", "codex")).toBe(false); });
});
