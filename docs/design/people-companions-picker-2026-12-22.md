# Every person's companion is a link; the robot picker lists people by name

**Type:** design note. **Status:** proposed, 2026-12-22. **Owner-approved: 2026-12-22.**

Jesse, 2026-12-22, looking at a robot's companion list: "why dont i see the users name and their companion names - this will not be usable once
I have tons of users." Two causes. The list showed only synths, and nobody had a link, because "Set as my default" wrote a plain pointer
(`persona.active_id` naming a synth) instead of making the person's own companion.

This supersedes `bundled-synths-and-bots-2026-12-22.md` section 1, "people are not rewired": a person's pointer now moves to a link.

## 1. A chosen companion is a link

- "Set as my default" on a synth now creates the person's link of it (or reuses the one they have) and points `persona.active_id` at the link
  (`PUT /api/companions/{id}/default`, through `chooseSynth`). If a link cannot be made the old pointer is kept, so a pick never fails; the fallback is written to the hub log.
- Boot migration `migratePointersToLinks` (`backend/src/lib/pointerLinksMigration.ts`): a stored `persona.active_id` that names a synth the person
  may use becomes a link of that synth with no overrides, and the pointer moves to it. Idempotent (a pointer that already names a link is kept),
  a log line per planned change before it applies (the same boot pattern as the other companion migrations; `migratePointersToLinks()` with no argument is the dry run), the value each person had under `data/backups/pointer-links/`, and the last result at
  `GET /api/companions/my/pointer-migration` (owner and admins).
- **Chats and memories: nothing moves.** A conversation keeps its `companion_id` (the synth id), person-scope memory belongs to the person and is
  not keyed by the companion, and the synth's own memory stays on the synth. The new link starts with no memory of its own, as every new link does
  (`linked-companions-2026-12-22.md`). This is the one way no row can be lost. Costs, stated: after the switch the person's new chats carry the link id, and
  the synth's own beats (life, not inherited research) are no longer read for them, since a link reads only its own and inherited research. The person's chat
  list is per person, not per companion, so old chats stay listed; only continuing an old open chat starts a fresh one.
- A person with no stored choice has no link and shows nothing under their name.
- A synth is "in use" (cannot be deleted) while a person's default or a robot names it or one of its links.

## 2. The picker

`GET /api/devices/{id}/companion` marks each `companions` entry `kind: "synth" | "person"`; a person's entry carries `person_id` and `person`, and its
`name` is the companion's own name. The robot page shows one searchable combobox (the kit's Combobox, as shipped): "No companion", "Synths" (with the
age label), then one group per person headed by their name, rows "Jesse: BMO". Search matches the person or the companion. The selection shows
the full row. Who may be listed is unchanged (`robotLinkChoices`): owner or admin only, the audience floor against the robot's controls, a
minor's companions only for a manager of that minor.

## Reuse check

Reused: `chooseSynth`, `createLink`, the link records, the existing picker route and its floor and visibility checks, the kit Combobox.
Rejected: moving a person's chats and memories onto the link (a shared table update cannot tell one person's rows from another's safely);
a new store; a Home wrapper around the kit element.
