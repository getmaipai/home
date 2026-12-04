# Coding key reach and coding sandbox audit (2026-12-03)

Read-only audit of origin/main (Home and Stack). Probes: GET only, status codes only.

## Q1: what the pi-lane key can reach

| Question | Answer | Evidence |
|---|---|---|
| Scope model | Per key `scopes` array: `turn`, `code`, `settings`, `diagnose`, `engine`. `settings`, `diagnose` and `engine` must be alone; `turn` and `code` may be combined. No roles or finer scopes. | `backend/src/lib/apiKeys.ts` (`CreateApiKeyInput`, `resolveApiKeyOutcome`) |
| Where a key is accepted | Only routes wrapped in `requireApiKey(scope)`: `/code/v1/*` (`code`), `POST /v1/chat/completions` (`turn`), `/api/operator/*` (`settings`, `diagnose`, `engine`). Everything else under `/api/*` takes a cookie session only. | `middleware/auth.ts:382`, `routes/codeGateway.ts:240`, `routes/openai.ts:74`, `routes/operator.ts` |
| Probes with the lane key | `GET /code/v1/models` 200; eight `/api/*` routes (auth, settings, people, jobs, memory, health, operator settings, operator engine) all 401; `GET /v1/models` 200 but it is the web app page, not an API. | curl, 2026-12-03 |
| Not probed | `POST /v1/chat/completions` (would run a turn). By code, it works only if the key also holds `turn`. Chat, image and voice roles are not keyed at all. | write, skipped |
| Power on `/code/v1` | The key acts as its person: coding role only, rate limit, daily token cap, the person's age floors, `max` tier by model name. | `codeGateway.ts` gate chain |
| `x-maipai-home-token` | Home's token for the Stack (`keys/home-view-token`, mode 600). On the Stack it authorizes every POST, PUT, PATCH and DELETE and the adult full view. That is full write power. | `docs/dev/stack-token.md`, `lib/stack/homeViewToken.ts` |
| Does Home honor the lane's copy? | No. The gateway builds its own Stack headers and forwards none of the caller's. Sent to `/code/v1` it grants nothing and only spreads the token into the agent's env. It matters only if a lane URL points straight at the Stack. `PI_LANE_STACK_TOKEN_FILE` is unset in the current config. | `pi_lane.py:262,398,449` |

Answer: the lane key reaches `/code/v1` only (coding model, as its person); it has no reach into `/api/*`, Stack admin, or other roles.

## Q2: how the product sandboxes coding for users

| Property | Product (Stack sandbox) | pi-lane now |
|---|---|---|
| Isolation | One Apple `container` VM per session, unprivileged user `agent` (uid 1000), caps dropped after the network lock loads | `sandbox-exec`, same user and kernel |
| Files readable | Only the session workspace (virtiofs bind at `/workspace`); no hub files, tokens, `~/.ssh` or keychains | Deny list for credential folders and Stack keys |
| Network | Host-only, no DNS, nft default drop; only the gateway address and the listed gateway ports. Start fails if the lock does not load. | Deny 8770 and 8787; 3000 open for the model |
| Environment | VM's own; Home sends one variable (`OPENCODE_CONFIG_CONTENT`, holding a code-only session key) | Inherits the whole parent environment plus `LANE_KEY` |
| Hub-side reads | Git on a clean copy with scrubbed env (`gitHost.ts` `gitChildEnv`); link-safe reader (`workspaceFs.ts`) | n/a |
| Terminal | Not built: the tab replays output (CODE-UX-06 open) | n/a |

The product is stronger than pi-lane on every row. Gaps in the product:

| # | Gap | Location | Test that fails before the fix |
|---|---|---|---|
| 1 | Env values go on the host `container exec -e K=V` command line, and the create path carries them as base64 in `-e`. Any local process can read the session key with `ps` while a turn runs. The existing test asserts this on purpose. | Stack `backend/src/lib/sandbox.ts:225,356`; test `backend/tests/sandbox.test.ts:165` | Exec with `env: {TOKEN: "sentinel"}`; assert no arg of any `container` call contains the sentinel |
| 2 | `gateway_ports` accepts any port 1 to 65535, including the Stack's own port and any hub port listening on all addresses, which the spike showed reachable once allowed. | Stack `routes/sandboxes.ts:15`, `sandbox.ts` `runArgs`; test `sandbox.test.ts:42` uses 3000 | POST create with `gateway_ports: [8770]` expects 400 |
| 3 | The sandbox listener checks source subnet and path, not which sandbox sent the request; a session key stolen in one VM works from another on the bridge. | Home `lib/codingSandboxListener.ts` `guardSandboxRequest` | Key minted for session A, request from another sandbox address expects 403 |
| 4 | No process or disk limits, and no planted-repo tests (hostile hook, outward link, runaway process). | Stack `sandbox.ts` header TODO; Home CODE-SAFE-03 open | CODE-SAFE-03 fixture suite |
| 5 | Base image `alpine:3.22` is a tag, not a digest. | Stack `backend/sandbox/Containerfile:3` (TODO-PIN) | Build check that every `FROM` has `@sha256:` |

## Recommended backlog items

1. **Keep session secrets off the host command line.** The Stack passes exec and create variables as `-e` arguments on the `container` command, readable by any local process. Send them through stdin or a mode 600 file the machine reads once, then delete it. Change the test that expects arguments.
2. **Refuse gateway ports the sandbox must never reach.** The Stack accepts any gateway port from the caller. Reject its own port and any port that is not the one sandbox listener,.
3. **Bind session keys to their sandbox.** The sandbox listener trusts any source on the bridge subnet. Record the sandbox address at create and have the gateway refuse a session key from any other address. Test with two sandboxes.
4. **Land CODE-SAFE-03 with limits.** Add process, disk and wall-clock limits to the sandbox and the planted-repo suite. Done when a hostile hook, an outward link and a fork loop leave the hub untouched and the session stops by its limit.
5. **Pin the sandbox base image by digest.** The Containerfile uses a floating tag. Pin the digest and fail the build check on any unpinned `FROM`.

pi-lane gap: `pi_env` copies the whole environment; it has no env allowlist.
