# Every robot reaches Home through its own leased ports (2026-12-22)

ROBOT-NET-00. One scheme for all robots, several of each kind, mixed: a robot is a device of kind `robot` with declared capabilities;
Home leases it one port per role those capabilities need, from one fixed range; a gateway on each port forwards only the routes
those capabilities allow; the tailnet policy has one narrow line that never grows with the robot count. Reachy is the first robot to
use it as built; StackChan moves onto the same scheme, additively. Nothing here is Reachy-only and nothing is "for now".

## Context

Reachy runs `tailscaled` as `tag:robot` (reachy-mini note `docs/design/reachy-tailnet-2026-12-21.md`). The policy today lets that tag reach
the Studio on `tcp:62923` and `tcp:62924`, StackChan's leased ports, and Reachy's Agent (`agent/home_client.py`, `home_pair.py`)
would need Home's whole web surface on port 3000 with a Home cookie. A robot on a stranger's Wi-Fi should hold a much smaller key.

StackChan today (`backend/src/lib/robotHost.ts`, ROBOT-HOST-01): one Bot app sidecar per robot, three ports (`voice`, `avatar`, `vision`) bound
once on the OS ephemeral range and kept in `robots/<deviceId>/host.json`. The Bot app translates the robot's own protocol to Home on `127.0.0.1`.
Ports are stable per robot but not predictable, which is why the policy names two by number.

## Decision

1. **One robot model.** A device of kind `robot` with `capabilities` (the field the device record already carries). Commons `spec` fixes
   the capability vocabulary and the map to roles: `mic` and `speaker` give `voice`, `screen` gives `avatar`, `camera` gives `vision`,
   and a robot served by the gateway also gets `control` (pairing, check-in, handling, events, state, sync); a robot with a translating
   Bot app does not, because its Bot app makes those calls to Home itself. The hosted record keeps its fields (`label`, `personId`, `secretHash`,
   `enrollCodeId`) and `ports` becomes a map by role. **Home sets a hosted robot's capabilities** when the admin adds it, never the robot: Quick Connect today
   approves the capabilities a robot announces without checking them (`routes/quickConnect.ts`), so it is changed to validate them
   against the spec vocabulary, ignore them for a hosted robot, and show the list to the approving admin for any other. Existing
   hosted StackChans, which carry only `no_vendor_login` today, get `mic`, `speaker`, `screen`, `camera` in a one-time migration.
2. **One lease scheme.** One port per role, leased once from `62900` to `62999`, bind-and-hold (never `freePort`, never killing a holder),
   kept in `host.json` forever. A hundred ports hold 25 robots of four roles, or 33 of three. If a home outgrows that, the range constant in spec and
   the one policy line change together; no per-robot policy edit ever.
3. **One route list.** The robot route list moves into spec: method, path pattern, and the capability or role that grants it. Home's
   `ROBOT_SESSION_ROUTES` (ROBOT-ROUTES-01, `middleware/auth.ts`) is built from it and the gateway reads the same list, so there is one
   definition (rule R2, principle 4). A robot's session gets the core routes plus those of its declared capabilities, not every robot's.
4. **One gateway.** Robots that already speak Home's protocol (Reachy) get the generic gateway mode of the shared Bot app
   (`maipai-bot-host run --gateway`): it opens the roles' ports and forwards allowed requests to Home on `127.0.0.1`. A robot with its
   own protocol (StackChan) keeps its translating Bot app on the same leased ports. Same lease, same supervisor, Repairs and Forget.
   The listener guards (source filter, nothing forwarded before authentication, rate limit, one device per port) live in the shared
   Bot app listener code, so the translating Bot app has them too; both are reachable from every `tag:robot` node.
5. **One tailnet rule**, applied by Jesse (Home never calls the Tailscale API):
   `{"action": "accept", "src": ["tag:robot"], "dst": ["<hub tailnet address>:62900-62999"], "proto": "tcp"}`, replacing the two single-port lines. A
   second tag per robot kind stays optional; it needs a new key per robot and the device token already blocks cross-robot use.
6. **Joining.** "Add a robot" in Home shows an enrollment bundle once: hub tailnet address, the `control` port and a single-use code. The owner pastes it on the robot.
   The Agent pairs through `control`, then reads its other ports from `/api/devices/me/hub-endpoints` (ROBOT-ENDPOINTS-01), the one
   source of Home's addresses for a robot, so no second copy exists. That route returns base URLs only today and hides the tailnet entry
   unless `robot.offlan.tailnet` is on; it gains, additively, a `ports` map by role and always lists the tailnet address for a robot with leased ports. Traffic is plain HTTP and WebSocket inside WireGuard; no certificate on the robot.

### What changes for StackChan

Additive only. Its record keeps `voice`, `avatar`, `vision`; its Bot app and protocol do not change. At its next start a lease outside the
range (an ephemeral port) is re-leased once into the range and the robot learns it on its next provision; 62923 and 62924 are already inside it. No new
port is added to it (it declares no `control` use because its Bot app talks to Home itself). Its sessions are scoped by its capabilities, and
every route it uses today stays on its list.

## Threat model

A thief or a hostile network holds the robot's saved Wi-Fi passwords, tailnet node key and device token. Numbers match the owner's list.

| # | Threat | Limit |
|---|---|---|
| 1 | Stolen or hostile-network robot | Tailnet policy: only the leased range, nothing on 3000 or any admin route. Credential is per robot (its device token and node key). Jesse removes one node in the Tailscale admin page, or Forget in Home revokes one token and closes only that robot's ports; no other robot is touched. ROBOT-ROUTES-01 refuses the session on every route off its list, on any port, including 3000 from the home LAN. |
| 2 | One robot impersonates or reads another | Each port is bound to one device by the listener; a token for another device is dropped. A session's routes come from capabilities that Home set, never ones the robot announced. |
| 3 | Unauthenticated connections | A port forwards nothing until the request is a pairing route or carries a valid token (WebSocket upgrades included). Failures are rate-limited per source and close the connection. The pairing routes (`quick-connect/code`, `quick-connect/poll`, `devices/redeem`; added 2026-12-25) are reachable only on the control port of a robot with no device token: Home passes that port to the gateway in `MAIPAI_GATEWAY_PAIRING_PORTS` at start, and the gateway shuts the window when a poll returns `approved`. Exact method and path, only `poll_token` as a query, bodies up to 4096 bytes, 20 requests a minute per port. |
| 4 | Pairing | A Quick Connect code is single-use, expires, and is approved by an admin in Home or enrolled from Home's own bundle; the hosted robot secret is stored hashed and deleted on use. |
| 5 | Internet exposure | No port forward and no listener beyond the lease range. The gateway accepts only private, tailnet (100.64.0.0/10) and loopback source addresses. A scan from outside must find nothing. |
| 6 | Secrets | Tailscale keys are paste-only by the owner and never enter Home or a repo; the bundle and codes are shown once and never logged; the token stays out of URLs: StackChan's Bot app today also accepts its token as `?token=` on the vision route, so that is removed and its firmware sends a header. |
| 7 | Robot side | Default-drop firewall (reachy-mini `maipai.nft`): in and out only for `tailscaled`, the hub range, DNS and DHCP. |

Stated limits: until Jesse revokes, a thief can talk to the household's robot as that robot, within its controls (child, teen and unknown-speaker
gates are unchanged). The robot may hold synced face prints on its card; what it stores is checked in the proof item. A guest network
sees that a WireGuard connection exists, not its content.

## Consequences

Port 3000 stays closed to every robot on the tailnet. A future body declares capabilities and gets the same narrow door. The gateway adds
one local hop on the duplex path, to be measured against the 38.6 Hz control loop and audio.

## Alternatives turned down

- **Reuse voice, avatar and vision as they are.** They do not carry check-in, pairing, events or sync, and avatar means nothing for a robot with no screen.
- **A path filter in the tailnet policy.** Tailscale policy filters ports, not paths.
- **Per-robot port numbers in the policy.** Every new robot would need a policy edit.
- **Lowering the system's ephemeral port floor.** A system change; the lease's bind check and the existing `port-in-use` Repairs item cover a clash.

## Supersedes

Two passages of ROBOT-HOST-01 (`robots-switch-and-install-2026-10-20.md`, section 2): the fixed `{voice, avatar, vision}` port shape,
now a role map from capabilities, and "ports chosen once by binding port 0" (OS ephemeral range), now the fixed range with a one-time
re-lease of any StackChan port outside it. Nothing else. Robot vision R1 to R5 and ROBOT-ROUTES-01 are kept.

## Order of work

Spec, commons tag and Home pin; gateway in the bot release; Home lease range, role map and capability scoping; Add a robot; Reachy Agent;
Jesse applies the policy line; tests; proof on the real robot at home, on the hotspot and on a guest network. Rows ROBOT-NET-01 to ROBOT-NET-09 under Robots.

## Installer provisions the gateway (2026-12-24)

`scripts/install.sh` runs `ensure_bot_host`: pinned uv 0.13.1 (digest checked) builds `<install>/.bot-host/venv` on managed Python 3.12 and installs the commons `bot-host-v0.89.0` commit tarball (digest checked) with no dependencies. The service definition then sets `MAIPAI_BOT_HOST_COMMAND` to that venv's `maipai-bot-host`. A failed download is not fatal: gateway mode stays off and says so. Bump the tag, commit and both digests together.
