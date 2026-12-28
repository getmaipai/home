import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { setHouseholdSettingValue } from "@/lib/settings";
import { linkAccount, defaultAccountFor } from "@/lib/accounts/store";
import { runMailTool } from "@/lib/accounts/mailTool";
import { __setSessionDepsForBench } from "@/lib/accounts/sessions";
import { __resetRunMemoryForTests } from "@/lib/accounts/runMemory";
import type { MailSession, OutgoingMail } from "@/lib/accounts/mailSession";
import { getPendingAsk } from "@/lib/conversationHistory";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { CATALOG } from "@/lib/modelCatalog";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { startRecordingProxy } from "../scripts/bench/conversationRunner";

const FINAL = { to: ["quill@example.com"], subject: "Final subject", body: "Final body, exact bytes." };
let people: ReturnType<typeof createBenchPeople>;
let drafts: Array<{ id: string; mail: OutgoingMail }>;
let sends: OutgoingMail[];
let deletes: string[];
let nextDraftId: number;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetLlmSupervisorForTests();
  __resetRunMemoryForTests();
  people = createBenchPeople();
  drafts = [];
  sends = [];
  deletes = [];
  nextDraftId = 1;
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  linkAccount(people.owner.id, { provider: "imap.example.com", account: "sage@example.test", auth: "password", verbs: ["mail_read", "mail_send"], secret: "fake-session-only", provenance: "test" });
  const session: MailSession = {
    async search() { return []; }, async read() { return { text: "", truncated: false }; },
    async send(mail) { sends.push(structuredClone(mail)); return { messageId: "<sent@example.test>", sentCopy: "server_saved" }; },
    async saveDraft(mail) { const id = `<draft-${nextDraftId++}@example.test>`; drafts.push({ id, mail: structuredClone(mail) }); return { draftId: id }; },
    async deleteDraft(id) { deletes.push(id); drafts = drafts.filter((draft) => draft.id !== id); }, async close() {},
  };
  __setSessionDepsForBench({ openImap: (async () => session) as never });
});

afterEach(() => {
  __setSessionDepsForBench(null);
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

async function withScriptedCalls<T>(calls: (request: ChatCompletionRequest) => Array<{ id: string; name: string; args: string }> | undefined, fn: () => Promise<T>): Promise<T> {
  __setToolOfferOverridesForTests(CATALOG.find((model) => model.id === "qwen3-8b-instruct-q4-k-m")?.turn_budget?.tools_offered ?? []);
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "Done.", scriptedToolCalls: (request) => {
    if (!request.tools?.some((tool) => tool.function.name === "mail")) return undefined;
    return calls(request)?.map((call) => ({ id: call.id, type: "function" as const, function: { name: call.name, arguments: call.args } }));
  } });
  const proxy = startRecordingProxy(stub.url);
  process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  __resetLlmSupervisorForTests();
  try { return await fn(); } finally { __setToolOfferOverridesForTests(null); proxy.stop(); await stub.stop(); }
}

const call = (id: string, args: Record<string, unknown>) => ({ id, name: "mail", args: JSON.stringify(args) });

describe("mail draft revisions through the real turn machine", () => {
  test("shows and sends the final card payload; stale yes and non-Home draft are untouched", async () => {
    const unrelated: OutgoingMail = { to: ["other@example.com"], subject: "Personal draft", text: "Leave this alone." };
    drafts.push({ id: "<not-home@example.test>", mail: unrelated });
    let conv: string | undefined;

    const steps = [
      call("draft-1", { action: "draft", to: FINAL.to, subject: "First subject", body: "First body." }),
      call("draft-2", { action: "draft", to: FINAL.to, subject: "Second subject", body: "Second body.", revises: true }),
      call("draft-3", { action: "draft", ...FINAL, revises: true }),
      call("send-old", { action: "send", ...FINAL }),
    ];
    const runOne = (index: number, utterance: string) => withScriptedCalls(() => [steps[index]!], async () => {
      const result = await runTurnNext(people.owner, "chat", utterance, conv ? { conversationId: conv } : {});
      if (!result.ok || result.kind !== "immediate") throw new Error("expected turn result");
      conv = result.value.conversation_id;
      if (index < 3 && result.value.confirm) {
        const approved = await runTurnNext(people.owner, "chat", "Yes", { conversationId: conv, ask_answer: { turn_id: result.value.turn_id, approved: true } });
        if (!approved.ok) throw new Error("draft approval did not resume");
      }
      return result.value;
    });
    await runOne(0, "Email Quill quill@example.com; save a draft.");
    await runOne(1, "Revise the draft for quill@example.com; change the subject and body.");
    await runOne(2, "Revise it again for quill@example.com and make this the final version.");
    expect(drafts.filter((draft) => draft.id !== "<not-home@example.test>")).toHaveLength(1);
    const parked = await runOne(3, "Ask me to send the final version to quill@example.com.");

    expect(parked.reply.text).toContain("Send this email from sage@example.test?");
    expect(parked.reply.text).toContain("To: quill@example.com");
    expect(parked.reply.text).toContain("Subject: Final subject");
    expect(parked.reply.text).toContain("Final body, exact bytes.");
    expect(parked.confirm).toMatchObject({ package_id: "mail", open: true });
    expect(drafts.find((draft) => draft.id === "<not-home@example.test>")?.mail).toEqual(unrelated);
    const pending = conv ? getPendingAsk(conv) : null;
    expect(pending?.args).toMatchObject({ action: "send", to: FINAL.to, subject: FINAL.subject, body: FINAL.body });
    expect(sends).toHaveLength(0);

    if (!conv) throw new Error("missing conversation id");
    const earlierYes = await runTurnNext(people.owner, "chat", "Yes", { conversationId: conv, ask_answer: { turn_id: "earlier-card", approved: true } });
    expect(earlierYes.ok).toBe(false);
    expect(sends).toHaveLength(0);
    expect(getPendingAsk(conv)?.turnId).toBe(parked.turn_id);

    expect(sends).toHaveLength(0);
    const account = defaultAccountFor(people.owner.id, "mail_send");
    if (!account) throw new Error("missing send account");
    const completed = await runMailTool({ actor: people.owner, band: "adult", args: { action: "send", account: account.id, ...FINAL }, callId: "send-final", run: { conversationId: conv }, write: { approved: true, context: [] } });
    expect(completed.status).toBe("succeeded");
    expect(sends).toEqual([{ to: FINAL.to, subject: FINAL.subject, text: FINAL.body }]);
    expect(deletes).toEqual(["<draft-1@example.test>", "<draft-2@example.test>", "<draft-3@example.test>"]);
    expect(drafts).toEqual([{ id: "<not-home@example.test>", mail: unrelated }]);
  });
});
