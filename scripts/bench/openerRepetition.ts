// FEEL-5: opener repetition bench (NAT-01 naturalness family). Ten spoken greetings in a row on a real
// hub must never share their first three words. A failure is fixed in the chat model's catalog sampling
// (RULES 3, with its three measurements), never with a prompt sentence.
//   bun scripts/bench/openerRepetition.ts <hubUrl> <cookieJarFile>
export function openerOf(reply: string): string {
  return reply.toLowerCase().replace(/[^a-z' ]/g, " ").split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
}

/** Openers used more than once, with their counts, in first-seen order. Empty means the row passes. */
export function repeatedOpeners(replies: string[]): Array<[string, number]> {
  const seen = new Map<string, number>();
  for (const reply of replies) { const key = openerOf(reply); seen.set(key, (seen.get(key) ?? 0) + 1); }
  return [...seen].filter(([, count]) => count > 1);
}

if (import.meta.main) {
  const [hub, jar] = process.argv.slice(2);
  if (!hub || !jar) { console.error("Usage: bun scripts/bench/openerRepetition.ts <hubUrl> <cookieJarFile>"); process.exit(2); }
  const cookie = (await Bun.file(jar).text()).split("\n").filter((l) => l.includes("\t")).map((l) => { const f = l.replace(/^#HttpOnly_/, "").split("\t"); return `${f[5]}=${f[6]}`; }).join("; ");
  const replies: string[] = [];
  for (let i = 0; i < 10; i++) {
    await Bun.sleep(7000); // the per-person turn rate limit
    const res = await fetch(`${hub}/api/turn/stream`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ text: "Hello", spoken: true }) });
    const lines = (await res.text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    replies.push(lines.filter((e) => e.type === "delta").map((e) => e.text).join(""));
    console.log(`${i + 1}. ${replies[i]}`);
  }
  const repeats = repeatedOpeners(replies);
  console.log(repeats.length ? `FAIL: repeated openers ${JSON.stringify(repeats)}` : "PASS: no two greetings share their first three words");
  process.exit(repeats.length ? 1 : 0);
}
