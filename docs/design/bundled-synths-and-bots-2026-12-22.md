# Bundled companions become synths; bots speak as each person's companion

**Type:** design note. **Status:** proposed, 2026-12-22. **Owner-approved: 2026-12-22.**

**Summary.** The nine companions that ship as packages (Buddy, MaiPai, Nova, Sprout, Riff, Pal, Rivet, Tessa, The Tutor) become
ordinary synths: one of each, listed in Synths, editable by an admin like any synth, linkable by anyone. Their ids do not change.
A robot keeps one admin-set default synth, and speaks as the recognized person's own companion when that person has one.

## Owner decisions

Jesse, in chat, 2026-12-22: "what is a bundled companion? doesn't sound like something we want", "why aren't those just synths",
and bots must use each person's linked companion, never one admin-chosen companion only. These extend
[linked-companions-2026-12-22.md](linked-companions-2026-12-22.md) (a synth is one character; a companion is a per-person link).

## 1. Bundled companions become synths

- **The id stays the package id** (`buddy`, `default`, `lively-adult`, ...). Everything keyed on it (`persona.active_id`, robot
  settings, conversations, memories, `companion.voice.<id>`, `companion.speech_rate.<id>`) keeps working with no rewrite.
- **Materialize at boot** (`bundledSynthsMigration.ts`, idempotent): for each package that is `kind: companion`, write
  `companions/<id>/manifest.json` as a real synth (the package manifest plus a `synth` block: owner is the household owner, provenance
  `migration:bundled-synth`, `subject_id` carried from `media_subjects.synth_id`). A folder that exists is never overwritten. The folder id
  rule accepts exactly these package ids besides the `hc-` shape. Dry-run log line first, a backup of any touched manifest, and a
  receipt at `GET /api/companions/my/bundled-migration` (admin, read-only).
- **Household folder wins** over the package everywhere (persona catalog, robot info, companion cards). The package stays as the
  shipped seed so a fresh install gets the same nine synths on first boot (fresh-install parity).
- **Refresh when untouched.** `.from-package` records the package manifest hash and the written hash. When the package changes in a
  later release and the folder still equals what was written, the boot rewrites it; an edited synth is never touched.
- **People are not rewired.** A person whose `persona.active_id` is `buddy` keeps talking to the synth directly with their chats and
  memories (keys unchanged). A link is made when they choose a synth as their companion (existing `POST /{id}/link`). This is the
  least risky path: no row moves, and nothing can be lost. The default for a person with none stays what it is today.
- **Removed:** "A bundled companion can't be changed. Make a copy." and `copyBundledCompanion`. An admin edits a bundled synth like any other.
  A bundled synth cannot be deleted (it would return on the next boot); deleting is refused with a plain line.

## 2. Bots speak as the person

`robot.companion.id` stays, now read as the robot's **default synth** (links are still refused there). For each turn and speech
request on a robot, `companionForSpeaker` picks, in order:

0. "Recognized" means the same evidence that opens that person's memory on a robot (rule 0, R5): evidence for this person at level `confirmed` (signed in, or a confirmed voice match). A face match alone or a name alone is not enough and gets step 3.
1. the speaker is recognized and has a link to the robot's default synth: that link (their overrides, their memories);
2. else the speaker's own active companion (a link, or a synth they chose directly);
3. else the robot's default synth; guests and unrecognized speakers always get this.

A candidate is used only if the speaker may see it, it is ready, and its audience floor fits the **stricter of the speaker's band
and the robot's controls**; otherwise the next step applies. A link is only ever read for its own person (rule 6a), so nobody
hears someone else's. This narrows "a link is never offered to a robot" in `linked-companions-2026-12-22.md` section 3: a link is still never listed for a robot
or stored in a robot setting, but it is resolved per confirmed speaker at turn time. Shipped synths pass `maySeeSynth` like any synth and keep the package audience floor.
The migration receipt route returns counts and synth ids only, no person ids and no per-person activity. The robot's controls still set the band of an unknown speaker, the robot voice setting and the guise keep their
order (guise, robot voice, companion voice). Device-level readers (faces, remarks, notices, `devices.ts`) keep the default synth.

## 3. An admin sets a robot to a person's companion

Jesse, in chat, 2026-12-22: "when I set a bot companion, I can set it as any user's companion." **Owner-approved: 2026-12-22.** This is the owner's
explicit act and narrows `linked-companions-2026-12-22.md` section 3 ("a link is never offered to a robot") for admins only.

- `robot.companion.id` may now hold a synth id **or a link id**. Only an owner or admin may write a link id there (the settings write already
  needs an admin). The picker lists synths, then people's companions labeled with the owner, for example "Tessa (Jesse's)". A child's or
  teen's companion is listed like any other, since a manager already sees it.
- **The admin's explicit choice wins.** A robot set to a link speaks as that link (its overrides, its memories) to everyone, including
  guests. Memories made while it talks belong to that link. "Follow whoever is talking" is a separate choice (`robot.companion.id` empty or a
  synth id, then section 2 applies) and stays the default for a synth setting. So: a link id means "always this person's"; a synth id means
  "this synth, or each recognized person's own companion".
- The audience floor still applies: the link's floor against the robot's controls, at write time and at every turn (a link that no longer fits reads as none).
- The link's owner is not shown their companion's use on a robot beyond their own Companions page (no new log or status line names them).
  The picker is an admin page that names a person next to a companion's name only, never an activity, text or record id (rule 6a's test).
  Architect 2026-12-22: APPROVED, no RULES.md conflict (rule 6a is about activity). Required and built: a link's memories open only for its confirmed owner (`getSynth` gates every read; a guest or another person gets the overrides and no memories, and writes into a link's memories stay with its owner); the link wins per speaker only while the floor and band check runs every turn; a minor's companion is offered only to a manager of that minor (`robotLinkChoices`); no log line carries the link id.

## Reuse check

- **Reused:** the household companion store and its folder layout, the persona catalog, the link resolver, `companionLayersOf`.
- **Rejected:** a parallel "bundled" record kind (the thing Jesse objected to); rewriting every id to `hc-` (moves chats and memories,
  risk of loss); a per-person robot setting (a link already holds the person's choice); a new store.
- **No spec change:** the synth block and `companion-link` already carry everything.

## Checks

Boot creates nine synths once; a second run changes nothing; an edited synth survives a package refresh; ids unchanged; Synths lists
the nine; a person's active bundled id still resolves; bot picks link, then active, then default; guest gets default; floor uses the
stricter band; another person's link is never offered.
