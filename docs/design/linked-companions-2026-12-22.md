# Linked companions: one synth per character, a link per person

**Type:** design note. **Status:** proposed, 2026-12-22. **Owner-approved: 2026-12-22.**

**Summary.** A synth is a character and there is exactly one of each. A person's companion is a link to a synth, not a copy of it.
The link holds that person's own overrides (persona, voice, look, speech) and their own memories. Everything the link does not
override follows the synth live. Nothing a person does to a link changes the synth. Links are never listed in Synths.

## Owner decision (reverses 2026-11-07)

Jesse, in chat, 2026-12-22: "a synth is a virtual character and there is exactly one of each (one Donald Trump, one BMO, one Ted).
Every user can choose any synth as their companion. A user's companion is NOT a copy: it is a customizable linked view of the synth,
with that user's own customizations (persona overrides, voice, look, speech settings) and its OWN memories, based on the synth. The
user's customizations and memories never change the shared synth. Companions must NOT be listed in the Synths app."

This replaces the 2026-11-07 decision in `talent-2026-11-07.md` section 1 and `talent-build-2026-11-07.md` section 3.2 ("picking a base
copies it into a private synth", `forkSynth`). Those passages now point here. The `forked_from` and `private_to` fields stay in the synth
shape: a legacy fork that cannot be linked (its base is gone) and a shared fork remain ordinary synths.

## 1. The link record

`companion-link` in `commons/spec` (JSON Schema, generated types):

| Field | Meaning |
|---|---|
| `id` | the companion id, `hc-` shaped, unique across synths and links. The one id every store keys on |
| `person_id` | the owner. Exactly one link per `(person_id, synth_id)` |
| `synth_id` | the base synth (a bundled companion or a household synth that is not itself a link) |
| `overrides.persona` | sparse patch of the companion fields: name, pronouns, tagline, backstory, interests, the dials, behavior and example lines |
| `overrides.voice` | `voice_id` and the speech-rate setting value |
| `overrides.look` | `own: true` when the person made their own look (files live in the link folder); absent means the synth's look |
| `overrides.speech` | `speech_style` (fillers and interjections), still run through the output floor on save |
| `provenance`, `created_at`, `updated_at`, `hlc` | the shared record stamps |

Storage: `companions/<id>/link.json` beside an optional `look/` folder. No `manifest.json`: a link is not a synth. A reader that wants
a manifest asks the resolver.

## 2. The resolver (the one place)

`resolveCompanion(id)` returns a manifest-shaped value: the synth's manifest with `overrides` laid over `companion`, the id replaced by
the link id, `audience` and `status` taken from the synth only (a link can never widen its audience or become ready by itself),
and a synth block with `owner_person_id` and `private_to` set to the person. `getHouseholdCompanion(id)` calls it for a link id, so every
reader that already takes a companion id (turn engine persona, voice, look, speech, states, packs, robot info) works unchanged. The persona catalog
(`PERSONAS`) lists links beside synths. A link whose synth is gone or not ready resolves to nothing and the person falls back to the
default companion; the link and its memories are kept.

- **Live from the synth:** every field not overridden, the audience and status, the life and beats, the look when not overridden.
- **Pinned by the person:** exactly the override keys. "Reset" deletes one key and the field follows the synth again.
- **Memory:** `memory_records.companion_id` is the link id (`scope = companion`). The synth's own memories are never read by a link and a
  link's are never read by anyone else. The link id is also the key of `companion.voice.<id>`, `companion.speech_rate.<id>`, conversations and tasks.

## 3. Listing and visibility

- `listSynths`, the Synths app and every picker of base synths use `listSynthIds()`: real synths only.
- A person's companions are `listLinksFor(person)`: their own links only. The Companions area shows them.
- Rule 6a: an adult's link is visible to nobody else, admin included. A manager sees a child's or teen's links as they see a minor's private fork today.
- Robots: amended by [bundled-synths-and-bots-2026-12-22.md](bundled-synths-and-bots-2026-12-22.md) section 3: an admin may set a robot to a person's link
  (the owner's explicit act), and a robot speaks as each confirmed speaker's own link. `companionsForControls` and the guise gate still use synths only. Before that amendment: a link is never offered to a robot and a link id
  stored in a robot setting reads as "none" (the migration repoints such a setting to the base synth and logs it).
- Shared household companions: a synth made by a household member and shared is a synth, and anyone may link to it. The old "share a
  fork" action applies to legacy forks only; a person who wants to publish a customized companion makes a new synth deliberately (the existing create flow).
- Gates (age band, real-person synths, `synths.of_me`): `maySeeSynth(actor, synth)` runs on the base at link time and at every turn.
  A synth that stops being allowed makes the link resolve to nothing until it is allowed again.

## 4. Routes

`POST /api/companions/:synthId/link` (choose: create or return my link, sets `persona.active_id` to the link id); `GET /api/companions/links` (mine);
`PATCH /api/companions/:id/link` (set overrides); `DELETE /api/companions/:id/link/overrides/:key` (reset one); `DELETE /api/companions/:id/link`
(remove my companion: memories are tombstoned as `deleteHouseholdCompanion` does today, `persona.active_id` falls back to the default).
The old `POST /:id/fork` route is removed. The Make it mine button becomes "Choose as my companion".

## 5. Migration

For each household companion with `forked_from` set, `private_to` set, and a base that exists and is not a link: the fork folder is
converted in place into a link with the same id. Overrides are the field-by-field diff of the fork's `companion` block against the base's. The look
folder stays when it differs from the base's (`overrides.look.own`) and is removed when identical. Because the id does not change, every
`companion_id` on memories, chats, tasks and settings keys, and `persona.active_id`, stays valid with no rewrite and no chance of losing a
row. Verified before the original `manifest.json` is deleted; a backup copy goes under `data/backups/linked-companions/`. Dry-run by
default, `--apply` writes, idempotent (a folder with `link.json` is skipped). Two forks of the same base by one person become one link
only if their diff is empty, otherwise both stay (reported). A robot setting that names a converted id is repointed to the base synth and logged. Fresh
installs have no forks and the same code paths.

## 6. Checks

Link resolves synth plus overrides; changing a link never changes the synth; two people's links are independent; memories stay per link;
the Synths listing excludes links; robot choices exclude links; migration (diff, idempotence, data intact); `persona.active_id` points at a link id.

## Reuse check

- **Existing code reused:** the household companion store (`householdCompanions.ts` folder layout, validation, memory tombstoning), the persona
  catalog, every reader that takes a companion id, and the existing settings keys. The link reuses the id space, so none of them changes.
- **Fork and copy (`forkSynth`, `copyCompanion`):** rejected. They duplicate the whole record, so a base fix never reaches the person and
  the Synths list fills with copies.
- **A generic merge or layering library (deep merge, JSON Merge Patch, overlay stores):** rejected. The merge is one shallow level over a
  fixed list of companion fields with per-field validation and an output floor on speech. A library would need the same field
  list and validation around it and adds a dependency for a dozen lines.
- **A new store such as a SQLite table:** rejected. Companions already live as folders with their look files; a link folder keeps the look
  files beside the record and needs no migration of the store.
- **Engine or shipped components:** none exist for per-person character overrides; the Companions screens are already kit and shell pages and stay as shipped.

## Supersedes

Replaces the 2026-11-07 owner decision that picking a base copies it into a private synth (`talent-2026-11-07.md` section 1, "Companion",
and `talent-build-2026-11-07.md` section 3.2, `forkSynth`). The `shareFork` and "Start fresh from the base" actions apply only to legacy forks.
Nothing in `RULES.md` is edited.
