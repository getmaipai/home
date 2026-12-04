# Localhost attack audit, 2026-12-03

Scope: a malicious web page on this Mac reaching local services (DNS rebinding, missing Host or Origin checks, CSRF, wildcard binds, CORS). Read-only: GET, HEAD and OPTIONS only. Addresses use 192.0.2.x (192.0.2.61 is this Mac's tailnet address).

Probes: (a) plain GET, (b) `Host: evil.example`, (c) `Origin: https://evil.example`, (d) OPTIONS preflight with `Access-Control-Request-Method: POST`. Results are status codes on loopback. ACAO is Access-Control-Allow-Origin.

## Listeners

19 MaiPai-related listeners (3 were down at probe time). Unrelated apps skipped: ControlCenter, rapportd, Sunshine, glass, tailscaled, Claude and Codex helper ports, SSH, SMB.

| Listener | Port, bind | Auth | Host check | Origin / CORS | Probe a/b/c/d | Verdict |
|---|---|---|---|---|---|---|
| Home live | 3000; loopback plain, tailnet and bridge TLS | cookie, SameSite=Strict | yes, 421 | foreign Origin on writes 403; no CORS; WebSocket upgrades unchecked | /api/health 401/421/401/404; / 200/421/200/200 | gap-low (fix 2) |
| Home Wyoming | 10700; `*` | API key as first message | n/a (raw TCP) | n/a | no HTTP answer | gap-low (fix 6) |
| Home sandbox door | bridge /24, only during Code turns | API key | peer /24, `/code/v1` only | none | not up | ok |
| Home coding gateway | `/code/v1`, `/v1/*` on 3000 | bearer key | skipped by design | no CORS | 401/401/401/404 | ok: no key, and the Authorization header forces a failing preflight |
| Home dev and Vite | 8866, 9866, 9804 (loopback, ::1) | demo data | Vite allowedHosts 403 | no ACAO | 9804: 404/403/404/204; others down | ok. `NODE_ENV=development` disables the Origin CSRF check |
| Home test stubs | 56645, 58037, 49176; `*` | none | none | none | 200/200/200/200 | gap (fix 5) |
| Stack | 8770; 127.0.0.1 | Home token on writes, app keys on `/v1` | yes, 421 | foreign Origin 403 on all methods; form bodies 415; no ACAO | /healthz 200/421/403/403; status 200/421/403/403 | ok (fix 4) |
| Stack tailnet admin | 8770; 192.0.2.61 | admin session | Host must equal address | foreign Origin 403 | status 401/421/403/403 | ok |
| Embed llama-server | 51874; loopback | per-launch key | none | echoes Origin, `Allow-Credentials: true` (llama.cpp default) | /health 200/200/200/200; /v1/models, /props, /slots, /metrics 401 | ok while the key holds |
| Speech worker | 51885 | launch key | yes | yes | 200/421/403/403 | ok |
| VoxCPM2 TTS | 50539 | launch key | yes | yes | 200/421/403/501 | ok |
| ddgs sidecar | 51870 | none seen | yes | yes | 200/403/403/501 | ok |
| Splash chat | 63662 | launch key | yes | yes | 200/403/403/403 | ok |
| Kiwix | 8790; loopback, runs as root | none | none | ACAO `*` | 200/200/200/no answer | gap-low (fix 7) |
| Bot body | 8765, 8766, 8767, 8777, 18775, 18776; `*` in dev run | bearer pairing token | none | Origin checked on two JSON routes only | 426/426/426 on 8765, 8766 | gap (fix 3) |
| Bot UI | 9782; loopback | session | yes, 403 | n/a | 302/403/302/501 | ok |
| StackChan viewer, model server | 8780 (also tailnet), 18001 | unknown | 8780 refuses evil Host | none | 8780 200/401/200/501; 18001 404 | ok (dev tools) |
| Local-stack llama-server | 8081 | not read | not read | not read | down | not assessed |
| Scratch `http.server` jobs | 5198, 8934 (listing), 8931 (tailnet) | none | none | none | 200 | gap-low (fix 8) |

## Code facts

- Home `hostCheck` runs first and skips `/v1/` and `/code/` (bearer only) and setup routes (`setupLocalOnly`). It accepts any address the Mac holds and any `*.ts.net` name. `crossSiteRejected` refuses writes whose Origin host:port differs from Host; a request with no Origin passes.
- Only `browserStack.ts` checks Origin on a WebSocket. `stt.ts` and `devices.ts` rely on the Strict cookie, but cookies ignore ports, so a page on another loopback port (scratch or dev server) is same-site.
- Stack has no CORS code and nothing reads `Sec-Fetch-Site`. ISOLATION-04 is confirmed live: the old `Host: evil.example` answer is now 421. NETPOLICY-01 (outbound SSRF and rebinding) is a different direction and still open.

## Coding agent (pi-lane)

From the code and profile:
- Pi runs with no MCP, extensions, skills or context files, `PI_OFFLINE=1`, and no web tool, so fetched web text never reaches it. Injection can arrive only through repo files, test output and `node_modules` text. Its bash can run anything; hooks block shell writes, git writes and whole-suite tests, not reads or local network calls.
- `sandbox.sb` is allow-default, denies the internet, allows outbound to all `localhost:*` ports and all unix sockets, restricts writes to the work tree, run folder, caches and git objects, and restricts no reads.
- `pi_env` copies the dispatcher's whole environment into the agent.

From runs inside `sandbox-exec` with this profile (read-only):
- GET to Stack 8770 /healthz 200, Home 3000 / 200, and the tailnet address on 8770 200.
- The Stack's Home token, the GitHub fallback token and the lane key are readable (existence test only). The SSH private key is absent.
- The app-helper socket is visible; it checks only the same user, so the agent can ask apps to quit. `SSH_AUTH_SOCK` is set and unix sockets are allowed (not run).

Impact: an injected instruction can read the Home token and send Stack writes (start or stop jobs, unload engines, generations). Internet exfiltration is blocked while the sandbox is on.

## Ranked fixes

1. **Close the agent's reach (high).** `sandbox.sb` and `pi_env` in `pi_lane.py`: deny `file-read*` on the Stack `keys/` folder, `~/.config/maipai`, `~/.ssh`, `~/Library/Keychains`; allow outbound only to the model hub's port; drop unix sockets; pass an env allowlist. Test (fails today): a real-sandbox case in `tests/scenarios.py` where `cat` of the token and `curl 127.0.0.1:8770/healthz` fail inside the profile while the model call works.
2. **Origin on every WebSocket upgrade (medium).** `backend/src/middleware/hostCheck.ts`: a GET with `Upgrade: websocket` and a foreign Origin gets 403. Test: `/api/stt/stream` with cookie and `Origin: http://127.0.0.1:9999` returns 403 (today it upgrades).
3. **Bot body (medium).** `xiaozhi/server.py` and `avatar/server.py` in the bot repo: refuse any upgrade that carries an Origin (firmware sends none) before `pairing.request` runs; bind the LAN only when a robot is paired. Test: upgrade with `Origin: https://evil.example` gets 403 and leaves no pending pairing.
4. **Reject `Sec-Fetch-Site: cross-site` (hardening).** Stack `loopbackGuard.ts` and Home `hostCheck.ts`. Test: `GET /stack/v1/status` with that header returns 403 (today 200).
5. **Test hygiene.** `backend/tests/localApp.test.ts`: kill stubs in `finally`, bind `127.0.0.1`. Test: no listener remains after the file runs.
6. **Wyoming.** `backend/src/index.ts`: TLS with the household leaf, or loopback until a satellite exists. Test: default bind is 127.0.0.1.
7. **Kiwix.** `backend/src/lib/kiwixSidecar.ts`: serve through Home's checked route or a proxy that drops ACAO. Test: `Origin: https://evil.example` gets no ACAO.
8. **Scratch servers.** Session tooling binds loopback, serves one preview folder, stops at session end.

Gaps: 7 (agent sandbox, Home WebSockets, bot body, Wyoming, test stubs, Kiwix, scratch servers).
