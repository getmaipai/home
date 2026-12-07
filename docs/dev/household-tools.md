# Household service tools

Seven tools reach the services a household runs at home: smart home (the `house` tool), photos, media, camera events, family files, places and the printer. Rule 1 in `docs/design/RULES.md` (amended 2026-12-07) allows them as one tool each, with one `action` enum, offered only when the household linked the service and the person's role and age allow it. The offer cap of 16 holds: a household tool gives way first, last registered first.

## Where the code is

| Piece | File |
|---|---|
| The registry: gate, spec, runner, read actions | `backend/src/lib/household/registry.ts`, list in `index.ts` |
| Offer, spec, dispatch, policy | wired once in `budget.ts`, `toolGates.ts`, `nodes/model.ts`, `nodes/tool.ts`, `nodes/policy.ts` |
| Address and key settings | `backend/src/settings/householdServiceKeys.ts` |
| LAN-only connection | `connectors/instances.ts` (`addressLanFetch`), `lanFetch.ts` |
| Undo for writes | `household/undo.ts`, merged into `accounts/journalRunners.ts` |

To add a tool: write one module with a gate, a spec and a runner, add it to `HOUSEHOLD_TOOLS`, add its settings keys, then run `bun run i18n:settings` and `bun run i18n:extract` in `frontend/`.

## Rules every household tool follows

- **Linked first.** The household sets the service's numeric LAN address in Settings, Integrations. A hostname or a public address is refused, so a vanity URL can never carry a command out of the house.
- **Per person.** Each person adds their own key, token or sign-in. The service's own rights then decide what that person sees.
- **Age and role.** Camera events are adults only. Printer changes are adults only. Places skip children. Media applies a maturity cap from the person's band. A guest never gets any of them.
- **Untrusted data.** A result carries both taint bits and the older result is stored as a cleared stub with only a row count.
- **Asks and undo.** A change that is hard to take back asks first (a media request, a print start or stop). Requests and pause or resume are written to the change journal, so Undo withdraws or reverses them. A print start cannot be undone, and the reply says so.
- **Nothing leaves the home except by consent.** Places (OpenStreetMap) is off until the household switches it on and then appears in the privacy table. Web search through SearXNG is listed there too, because SearXNG sends the words on to public engines.
- **Tests run against fakes.** Examples use `192.168.x.x` addresses, `example.com` and persona names.

## Not built

Printing a document on the inkjet printer goes through Home Assistant printer entities and is not in the `printer` tool. Camera pictures and clips are never offered to the model.
