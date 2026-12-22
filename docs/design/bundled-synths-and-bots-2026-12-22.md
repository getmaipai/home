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

## 2. A robot's companion: exactly two options

Jesse, in chat, 2026-12-22, rejecting per-speaker resolution: "I think all of this is wrong. it should be as simple as - set to a users companion or
set to a synth that has no memories". **Owner-approved: 2026-12-22.** This supersedes the earlier "robots speak as the recognized person"
design (`companionForSpeaker`, `speakerRecognized`, the per-speaker link lookup and the active-companion fallback; removed).

`robot.companion.id` holds one of:

- **(a) A person's companion (their link).** The robot is that companion for everyone, guests and recognized people alike: the person's overrides
  (name, persona, voice, look, speech) and the link's own memory. Only an owner or admin sets it. The picker names the person ("Tessa (Jesse's)"). A child's or
  teen's companion is offered only to a manager of that minor. Memories made while the robot talks belong to that link, and only on turns where its owner is the confirmed speaker (section 3).
- **(b) A plain synth.** The robot is that synth, as it is, for everyone, with **no memories**: it reads no companion memory and writes none, and
  there is no per-speaker or per-person switching and no fallback to anyone's active companion. Existing assignments (StackChan on Rivet,
  Reachy on Tessa) are option (b) unchanged.
- **Nothing:** unchanged: the strictest (child) result.

The audience floor is unchanged: the companion's floor must fit the robot's controls, at write time and at every turn. The robot voice and guise settings keep
their order (guise, robot voice, companion voice).

**What "no memories" means for (b).** A plain synth contributes no memory: its own companion-scope records (life, research, beats) are not
read, and a turn on that robot closes the memory reach the way an unidentified speaker does for reading and writing (profile card, recall, episodes,
the memory judge's writes, memory-touching tools); the robot's turns do not otherwise change (lights, timers and the rest still work for a recognized person, because that is a
tool gate, not memory). The household layer follows: no household memory is read or written on a plain-synth robot. A robot with no companion at all behaves as before.

## 3. Setting a robot to a person's companion

Jesse, 2026-12-22: "when I set a bot companion, I can set it as any user's companion." **Owner-approved: 2026-12-22.** This narrows
`linked-companions-2026-12-22.md` section 3 ("a link is never offered to a robot") for admins only. `robot.companion.id` may hold a link id; only an
owner or admin writes it, a child's or teen's companion only for their manager (`robotLinkChoices`), and the picker shows the person beside
the companion's name and nothing else (rule 6a names activity, not this). No log line carries the link id.

**Link memory on a robot (after the architect's second and third rulings).** Rule 0 asks that conversation-derived records reach nobody but
the person they are about. That is enforced at the data layer, not by a robot rule: a link's companion-scope records are visible only to the
link's owner (`maySeeSynth`, `list` and `recall` return none for a guest or another person; tested end to end), and a person-scope record always belongs
to its speaker. On a robot set to a link: everyone gets the companion's name, persona, voice and look; the owner (recognized) also gets the
link's memory; a recognized non-owner reads only their own person-scope records, and the judge writes only their own records; an unidentified
speaker or guest reads and writes nothing (`speakerIsAnonymous`, unchanged). No record of one person is ever read for another.

**Open disagreement, kept on Jesse's explicit word.** The architect also asked that an adult's link be visible to nobody else, so the admin picker
must not list it. Jesse said an admin may set a robot to any user's companion, so the picker lists it, labeled with the person. No `RULES.md`
change is made; the call is logged in the away log for Jesse to confirm.

## Reuse check

- **Reused:** the household companion store and its folder layout, the persona catalog, the link resolver, `companionLayersOf`.
- **Rejected:** a parallel "bundled" record kind (the thing Jesse objected to); rewriting every id to `hc-` (moves chats and memories,
  risk of loss); a per-person robot setting (a link already holds the person's choice); a new store.
- **No spec change:** the synth block and `companion-link` already carry everything.

## Checks

Boot creates nine synths once; a second run changes nothing; an edited synth survives a package refresh; ids unchanged; Synths lists
the nine; a person's active bundled id still resolves. Robots: a plain synth or a person's link is the same for everyone (no switching, guests
included); a plain-synth robot reads no memory and the memory judge, the profile card, recall, episodes, the impression tool and memory-permission
tools stay closed on it (other tools still work); a link's memory opens only for its owner (a guest or another person gets none); the picker
labels a link with its person; the floor uses the stricter band.
