// Crash case: probe a judge on the chat process (second slot) and a separate judge process every 300 ms while the orchestrator kills and restarts chat.
// bun crash.ts --a http://127.0.0.1:9815 --b http://127.0.0.1:9811 --seconds 150 --out file.json
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1]! : undefined; };
const A = arg("a")!, B = arg("b")!, SECONDS = Number(arg("seconds") ?? "120"), OUT = arg("out")!;
const body = JSON.stringify({ model: "judge", messages: [{ role: "user", content: "Title this chat in four words: tomato plant care" }], max_tokens: 12, temperature: 0 });
async function probe(u: string) { const t = performance.now(); try { const r = await fetch(`${u}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(3000) }); return { ok: r.ok, status: r.status, ms: Math.round(performance.now() - t) }; } catch (e) { return { ok: false, status: String(e).slice(0, 40), ms: Math.round(performance.now() - t) }; } }
const t0 = performance.now(); const log: any[] = [];
while (performance.now() - t0 < SECONDS * 1000) {
  const [a, b] = await Promise.all([probe(A), probe(B)]);
  log.push({ t: Math.round((performance.now() - t0) / 100) / 10, a, b });
  await new Promise((r) => setTimeout(r, 300));
}
await Bun.write(OUT, JSON.stringify(log));
const fa = log.filter((l) => !l.a.ok), fb = log.filter((l) => !l.b.ok);
const lastFailA = fa.at(-1)?.t, firstFailA = fa[0]?.t;
console.log(JSON.stringify({ probes: log.length, chatSlotFails: fa.length, firstFailAt: firstFailA, recoveredAfter: lastFailA, separateFails: fb.length }));
