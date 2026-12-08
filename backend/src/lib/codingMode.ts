import { CodingModeReadiness, type CodingModeReadiness as Readiness } from "@maipai/spec/gen/ts/coding-mode-readiness.js";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { missingCodingPiece } from "@/lib/stackCodingPieces";
import { getStackClient } from "@/lib/stackEngine";
import { listApiKeysForAdmin } from "@/lib/apiKeys";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { codingClientLater } from "@/lib/setupState";

const anchors = ["Turn on coding", "Choose a coding engine", "Add the model files", "Check your computer", "Make room in memory", "Test the coding model", "Connect a coding app", "Check coding speed"];
export async function codingModeReadiness(): Promise<Readiness> {
  const base: Array<{ id: string; state: "done" | "can_do" | "manual"; reason_key: string; doc_anchor: string }> = [];
  const add = (id: string, okay: boolean, falseState: "can_do" | "manual", ix: number) => base.push({ id, state: okay ? "done" : falseState, reason_key: id, doc_anchor: anchors[ix]! });
  const codingOn = getHouseholdSettingValue("coding.enabled") === true;
  add("coding_enabled", false, "can_do", 0);
  let chatInstalled = false;
  try {
    const roles = await getStackClient().roles();
    chatInstalled = roles.roles.some((role) => role.id === "chat" && role.state.state !== "notInstalled");
  }
  catch {
    if (base[0]) base[0].state = "manual";
    for (const [id, ix] of [["engine",1],["pieces",2],["hardware",3],["memory",4],["self_test",5]] as const) add(id, false, "manual", ix);
    add("client", hasCodeKey() || codingClientLater(), "can_do", 6);
    add("bench", false, "manual", 7);
    return CodingModeReadiness.parse({ ready:false, first_unmet:base.find(x=>x.state!=="done")!.id, checked_at:new Date().toISOString(), items:base, provenance:"home: coding mode readiness check", hlc:nextHlc() });
  }
  if (base[0]) base[0].state = codingOn && chatInstalled && !missingCodingPiece() ? "done" : codingOn ? "manual" : "can_do";
  // Coding rides the chat engine's lanes (Qwen4, 2026-12-08): no second engine, no swap, no self-test. The chat model being installed is the one thing it needs from the computer.
  add("engine", chatInstalled, "manual", 1); add("pieces", chatInstalled, "can_do", 2); add("hardware", chatInstalled, "manual", 3); add("memory", chatInstalled, "manual", 4);
  add("self_test", chatInstalled, "can_do", 5);
  add("client", hasCodeKey() || codingClientLater(), "can_do", 6); add("bench", chatInstalled, "manual", 7);
  return CodingModeReadiness.parse({ ready:base.every(x=>x.state==="done"), first_unmet:base.find(x=>x.state!=="done")?.id ?? null, checked_at:new Date().toISOString(), items:base, provenance:"home: coding mode readiness check", hlc:nextHlc() });
}
function hasCodeKey(): boolean {
  return db.select().from(people).all().some(person => listApiKeysForAdmin(person as never).some(key => key.status === "active" && key.scopes.includes("code")));
}
