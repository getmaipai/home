// Attaching a picture to a chat turn over the hub's own routes, shared by the gates that ask about pictures.
import { expect } from "bun:test";
import type { HomeProcess, Session } from "./homeProcess";

export function pictureChat(home: () => HomeProcess, person: () => Session) {
  let conversationId = "";
  return async function ask(text: string, picture: Uint8Array): Promise<string> {
    const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
    const form = new FormData();
    form.append("file", new File([picture], "picture.png", { type: "image/png" }));
    form.append("turn_id", turnId);
    if (conversationId) form.append("conversation_id", conversationId);
    const uploaded = await fetch(new URL("/api/attachments/upload", home().base), { method: "POST", headers: { cookie: person().cookieHeader() }, body: form });
    expect(uploaded.status, await uploaded.clone().text()).toBe(201);
    const stored = (await uploaded.json()) as { conversation_id: string; image: unknown };
    conversationId = stored.conversation_id;
    const body = { surface: "chat", text, conversation_id: conversationId, turn_id: turnId, images: [stored.image] };
    let res = await person().post("/api/turn", body);
    for (let attempt = 0; res.status === 429 && attempt < 6; attempt++) { await Bun.sleep(2_100); res = await person().post("/api/turn", body); }
    const raw = await res.text();
    expect(res.status, raw).toBe(200);
    const events = raw.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as any);
    const done = events.find((e) => e.type === "done") ?? events.find((e) => e.reply !== undefined);
    if (!done) throw new Error("the turn ended without a reply: " + raw.slice(0, 2000));
    return String(done.value?.reply?.text ?? done.reply?.text ?? events.filter((e) => e.type === "delta").map((e) => e.text).join(""));
  };
}

/** The reply text of the newest tool message, as the model sees it. */
export function lastToolReply(request: any): string | null {
  const last = (request?.messages ?? []).filter((m: any) => m.role === "tool").at(-1);
  if (!last) return null;
  const content = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  return /"reply":"((?:[^"\\]|\\.)*)"/.exec(content)?.[1]?.replace(/\\"/g, "\"") ?? null;
}
