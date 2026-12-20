// DATA-LOCATION-01b and -02c: the one small server a database-free child of
// the boot guard runs while the hub cannot (waiting for a drive, or moving
// data). It never imports @/app or @/db. The guard that started the child is
// blocked in a synchronous wait and cannot pass a signal on, so the child
// follows it out if it dies.

export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Only the machine itself sees full paths: these pages have no sign-in. A
 * forwarded request came through a proxy, so it is not the machine itself. */
export function isFromThisMachine(address: string | undefined, headers: Headers): boolean {
  for (const name of headers.keys()) {
    const lower = name.toLowerCase();
    if (lower === "forwarded" || lower === "x-real-ip" || lower.startsWith("x-forwarded-") || lower.startsWith("tailscale-")) return false;
  }
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/** A plain page in the hold servers' one look. `refresh` reloads it. */
export function holdPage(title: string, bodyHtml: string, refreshSeconds: number): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="${refreshSeconds}"><title>${escapeHtml(title)}</title>` +
      `<body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem">${bodyHtml}`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/** Serves on PORT (or 8787) until the process exits, and exits with the
 * parent. `respond` gets whether the request came from the machine itself. */
export function startHoldServer(respond: (url: URL, local: boolean) => Response): ReturnType<typeof Bun.serve> {
  const parent = process.ppid;
  const server = Bun.serve({
    port: Number(process.env.PORT) || 8787,
    fetch: (req, srv) => respond(new URL(req.url), isFromThisMachine(srv.requestIP(req)?.address, req.headers)),
  });
  setInterval(() => {
    if (process.ppid !== parent) process.exit(0);
  }, 500);
  return server;
}
