// S1 (issues register 2026-12-02): an end-to-end settings canary. A sampling or thinking setting counts as "reaching the engine" only when the
// engine's own output proves it: `top_k` 1 must give the same text twice, and temperature 2 with `top_k` 0 must not. Run it on every path Home uses
// (Stack direct, the chat turn path) after a ship that touches the Stack, the gateway or an engine pin:
//   bun scripts/settingsCanary.ts --url http://127.0.0.1:8770/v1 --model chat --token-file <file> [--expect honor|pinned]
// Exit 0 = both settings reached the engine; 1 = a setting was dropped or the probe could not run (an error is never a pass).
export interface CanaryOptions { url: string; model: string; headers: Record<string, string>; prompt?: string; maxTokens?: number;
  /** "honor": a client setting must reach the engine (the coding role with `client_sampling` on). "pinned": the layer sets its own sampling and must DROP the client's (Stack chat and coding roles by default, RULES chat rule 3); the canary then proves the pin is what runs. */
  expect?: "honor" | "pinned" }
export interface CanaryResult { ok: boolean; topK1Identical: boolean; hotVaries: boolean; detail: string }

async function ask(o: CanaryOptions, sampling: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${o.url.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...o.headers },
    body: JSON.stringify({ model: o.model, max_tokens: o.maxTokens ?? 48, messages: [{ role: "user", content: o.prompt ?? "Write one sentence about a lighthouse." }], chat_template_kwargs: { enable_thinking: false }, ...sampling }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${o.url}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text) throw new Error("empty answer");
  return text;
}

export async function runCanary(o: CanaryOptions): Promise<CanaryResult> {
  try {
    const cold = { temperature: 1, top_k: 1 };
    const hot = { temperature: 2, top_p: 1, top_k: 0 };
    const [c1, c2] = [await ask(o, cold), await ask(o, cold)];
    const [h1, h2] = [await ask(o, hot), await ask(o, hot)];
    const topK1Identical = c1 === c2;
    const hotVaries = h1 !== h2 && h1 !== c1;
    const pinned = o.expect === "pinned";
    const ok = pinned ? !topK1Identical : topK1Identical && hotVaries;
    return { ok, topK1Identical, hotVaries, detail: pinned ? (ok ? "client top_k 1 was dropped: the layer's pinned sampling is what runs" : "client top_k 1 reached the engine on a pinned path (the pin is not applied)") : ok ? "top_k 1 gave identical text twice and temperature 2 varied: the sampling settings reach the engine" : `${topK1Identical ? "" : "top_k 1 gave different text (top_k dropped). "}${hotVaries ? "" : "temperature 2 gave the same text as the cold probe or itself (temperature dropped)."}`.trim() };
  } catch (e) {
    return { ok: false, topK1Identical: false, hotVaries: false, detail: `probe could not run: ${(e as Error).message}` };
  }
}

if (import.meta.main) {
  const arg = (n: string) => { const i = Bun.argv.indexOf(`--${n}`); return i > 0 ? Bun.argv[i + 1] : undefined; };
  const url = arg("url"), model = arg("model") ?? "chat", expect = (arg("expect") ?? "honor") as "honor" | "pinned", tokenFile = arg("token-file");
  if (!url || !tokenFile) { console.error("usage: bun scripts/settingsCanary.ts --url <base /v1 url> --model <chat|coding> --token-file <file>"); process.exit(2); }
  const token = (await Bun.file(tokenFile).text()).trim();
  const r = await runCanary({ url, model, headers: { "x-maipai-home-token": token }, expect });
  console.log(`settings canary ${r.ok ? "PASS" : "FAIL"} (${model}): ${r.detail}`);
  process.exit(r.ok ? 0 : 1);
}
