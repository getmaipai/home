// Turns a raw recording from record.mjs into a fixture that is safe to commit: `node scrub.mjs <raw.ndjson> <fixture.ndjson>`.
// It drops what is personal or not needed for a replay: the account notifications (they carry the account's email), the list of the person's own
// commands and skills, opaque usage scope ids, and the client's own parameters (they hold local paths). Run it on every new recording.
import { readFileSync, writeFileSync } from "node:fs";
const [, , from, to] = process.argv;
const out = [];
for (const line of readFileSync(from, "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(line); const m = r.m;
  if (r.d === "c") { out.push({ d: "c", m: { jsonrpc: "2.0", ...(m.id !== undefined ? { id: m.id } : {}), ...(m.method ? { method: m.method } : {}), ...(m.method === "session/set_config_option" ? { params: { configId: m.params?.configId, value: m.params?.value } } : {}), ...(m.result ? { result: m.result } : {}) } }); continue; }
  if (m.method === "auth/status_update" || m.method === "_auth/status_update") continue;
  const u = m.params?.update;
  if (u?.sessionUpdate === "available_commands_update") u.availableCommands = [];
  // The recording computer's own reply footer (from that person's instructions for the program) is not part of the answer under test.
  if (u?.sessionUpdate === "agent_message_chunk" && typeof u.content?.text === "string") { if (/^(ATE: |OU: n|othing$)|STATE: /.test(u.content.text)) continue; u.content.text = u.content.text.replace(/\n\nST$/, ""); }
  if (u?._meta?.["_claude/rateLimit"]?.usageScopes) delete u._meta["_claude/rateLimit"].usageScopes;
  if (u?._meta?.claudeCode?.toolResponse?.agentId) u._meta.claudeCode.toolResponse.agentId = "helper-1";
  out.push(r);
}
// The program writes a long dash in some of its own lines; the repository keeps none.
writeFileSync(to, (out.map((r) => JSON.stringify(r)).join("\n") + "\n").split("\u2014").join("-"));
