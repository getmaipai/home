import { beforeEach, expect, test } from "bun:test";
import { DEFAULT_PICK, agentMentionItems, codeAgentFixtures, composerPlaceholder, composerSlashCommands, getPick, loadPick, pickLabel, readPick, resetPickStore, setPick, startNewChatPick, writePick } from "@/shell/composer/composerPick";

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

beforeEach(() => { resetPickStore(); localStorage.clear(); });

test("the default is Auto and asks first", () => {
  expect(readPick(memory(), "p1", true)).toEqual(DEFAULT_PICK);
  expect(pickLabel(DEFAULT_PICK.choice, () => "x")).toBe("Auto");
});

// Owner decision 2027-01-01: a light request ran as a web search because Thinking carried over from an older chat.
test("a new chat starts on the local chat choice, whatever was picked last; the permission mode is kept", () => {
  const store = memory();
  writePick(store, "p1", { choice: { kind: "code", agent: "codex", model: "gpt-6-luna", effort: "high" }, permission: "plan" });
  expect(readPick(store, "p1", true)).toEqual({ choice: DEFAULT_PICK.choice, permission: "plan" });
  writePick(store, "p1", { choice: { kind: "chat", id: "thinking" }, permission: "ask" });
  expect(readPick(store, "p1", true).choice).toEqual(DEFAULT_PICK.choice);
  expect(readPick(store, "p2", true)).toEqual(DEFAULT_PICK);
});

test("starting a new chat puts the pick back on the local chat choice", () => {
  resetPickStore();
  setPick({ choice: { kind: "chat", id: "thinking" } });
  startNewChatPick();
  expect(getPick().choice).toEqual(DEFAULT_PICK.choice);
  resetPickStore();
});

test("a person with coding off never gets a Code choice back", () => {
  const store = memory();
  writePick(store, "p1", { choice: { kind: "code", agent: "codex", model: "gpt-6-luna", effort: "high" }, permission: "plan" });
  expect(readPick(store, "p1", false)).toEqual(DEFAULT_PICK);
});

test("an agent with no account is not a stored choice", () => {
  const store = memory();
  writePick(store, "p1", { choice: { kind: "code", agent: "claude-api", model: "sonnet-5.5", effort: "low" }, permission: "ask" });
  expect(readPick(store, "p1", true).choice).toEqual({ kind: "auto" });
});

test("the closed control reads worker, model and effort", () => {
  expect(pickLabel({ kind: "code", agent: "claude-code", model: "sonnet-5.5", effort: "high" }, () => "x")).toBe("Claude Sonnet 5.5 \u00b7 High");
  expect(pickLabel({ kind: "code", agent: "local", model: "standard", effort: "medium" }, () => "x")).toBe("Local Standard");
});

test("setPick keeps the pick in this browser for the loaded person", () => {
  loadPick("p9", true);
  setPick({ choice: { kind: "chat", id: "thinking" } });
  expect(getPick().choice).toEqual({ kind: "chat", id: "thinking" });
  expect(JSON.parse(localStorage.getItem("maipai.composer.pick.p9")!).choice.id).toBe("thinking");
});

test("the Code group lists four agents; the one without an account is not ready", () => {
  const agents = codeAgentFixtures();
  expect(agents.map((a) => a.name)).toEqual(["Local coder", "Claude Code", "Codex", "Claude API"]);
  expect(agents.filter((a) => !a.ready).map((a) => a.id)).toEqual(["claude-api"]);
  expect(agents[0]!.defaultModel).toBe("standard");
  expect(agents[1]!.models.map((m) => m.label)).toEqual(["Fable 5.2", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
  expect(agents[1]!.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(agents.every((a) => a.meters.length === 0 && !/[%$]/.test(a.usage))).toBe(true);
});

test("slash commands are mode, model, stop, new, plan", () => {
  const noop = () => {};
  expect(composerSlashCommands({ openPicker: noop, openPermission: noop, stop: noop, newChat: noop, plan: noop }).map((c) => c.label)).toEqual(["/mode", "/model", "/stop", "/new", "/plan"]);
});

test("placeholder and @ names carry no coding word for a person with coding off", () => {
  expect(composerPlaceholder(true)).toBe("Ask, give a task, or start on code");
  expect(composerPlaceholder(false)).toBeUndefined();
  expect(agentMentionItems(false)).toEqual([]);
  expect(agentMentionItems(true).map((m) => m.label)).toEqual(["Local coder", "Claude Code", "Codex"]);
});
