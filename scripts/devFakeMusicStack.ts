// DEV-FAKE-MUSIC-01: a dev-only front for a development hub's Stack. It says the music engine is ready, so the Create page shows its composer enabled
// and the phone and desktop layouts can be looked at; every other path goes to the real Stack. It never accepts a song job. Demo data only; the
// family hub and the real Stack are untouched. Run: bun scripts/devFakeMusicStack.ts [port] [upstream], then start the dev hub with --stack http://127.0.0.1:<port>.
const READY = { music: { available: true, state: "ready", limits: { min_seconds: 10, max_seconds: 240 }, quality: ["quick", "detailed"], default_quality: "quick", transcribe: { available: false } } };

export function fakeMusicStackHandler(forward: (request: Request) => Promise<Response>): (request: Request) => Promise<Response> {
  return async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/stack/v1/music") return Response.json(READY);
    if (request.method === "POST" && /\/music|\/audio\/sound/.test(path)) return new Response("Dev fake: songs are not made here.", { status: 503 });
    return forward(request);
  };
}

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 8771);
  const upstream = process.argv[3] ?? "http://127.0.0.1:8770";
  const handle = fakeMusicStackHandler((request) => { const url = new URL(request.url); return fetch(new Request(upstream + url.pathname + url.search, request)); });
  Bun.serve({ port, hostname: "127.0.0.1", fetch: handle });
  console.log(`dev fake music stack on 127.0.0.1:${port}, forwarding to ${upstream}`);
}
