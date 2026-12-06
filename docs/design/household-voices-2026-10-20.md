# Voices made at home (2026-10-20)

**Amended 2026-11-05 (AUDIO-PARITY-01 V4, `Owner-approved: 2026-11-05`).** Jesse ruled "Voice cloning for everyone is fine", then "everyone means
everyone not just adult". Decision 7 and the minor rule below are replaced as marked; the rest of this note stands. See
[audio-parity-2026-11-05.md](audio-parity-2026-11-05.md) (V4).

**Amended 2026-12-06 (VOICES-02b, engine).** The voice engine for everything below is VoxCPM2, not Chatterbox Turbo: Jesse ruled it by blind listening on
2026-11-19 (VoxCPM2 first, Chatterbox Turbo fourth; see "Starter voices on VoxCPM2" at the end). Chatterbox Turbo is the older engine this note was first
written against; its numbers under "Verified" stay as history, and the Stack keeps it as a selectable engine for a household's own clip voices only.
The eleven starter voices never use it.

Design note for the minimum of VOICES-02, VOICES-03 and VOICES-04. Owner ruling (Jesse, 2026-10-18): "Admin can create a voice
with whatever they want, no limitations." Rules in [RULES.md](RULES.md) govern; nothing here asks for a rule change (age and surface
gates outrank everything: ~~a child or teen never lists, picks or hears a clip voice~~ (replaced 2026-11-05: every member but a guest may make, list, hear
and pick a clip voice), and the text floors apply to everything any voice says).

## What it is

An owner or admin makes a voice from one recording of 6 to 30 seconds, names it, optionally sets a sampling temperature
(0.1 to 2.0) and a pitch offset (-12 to 12 semitones, formants kept), and can hear it at once. Everyone can pick it for
themselves (Voices) and for a robot (Home settings, Devices, the robot, "This robot" card, `robot.voice.id`). The robot then speaks
in it. The engine is VoxCPM2 (`mlx-community/VoxCPM2-bf16`, or the 4-bit build on the Reduced setup), which encodes the clip itself; Pocket TTS
cannot clone and ignores all of it. (First written for Chatterbox Turbo, `mlx-community/chatterbox-turbo-fp16`; see the amendment above.)

## Decisions

1. **Home is the master of the voice; the Stack only renders.** The record is the `HouseholdVoice` spec record (commons
   `spec-v0.1.198`), kept in Home's existing `cloned_voices` table (two new nullable columns, `temperature` and
   `pitch_semitones`; old rows stay usable and read as engine default and no shift) with the clip file beside it. The Stack keeps
   no voice store: each speech request carries the clip's address on the household's own network, the temperature and the pitch.
   This deliberately replaces VOICES-02's `POST/DELETE /v1/voices` (a second copy of the record, which principle 1 forbids) and
   the "eleven starter voices" part of the row, which stays open.
2. **The voice id is a plain token** (`voice-<16 letters and digits>`), the same value `tts.voice_id` and `robot.voice.id` hold, so
   the existing select validation, the robot's voice list and the settings routes need no new shape. Home resolves the token to the
   clip address and the settings at the one speech seam (`lib/tts.ts`), before the engine-voice resolution.
3. **Making a voice proves it.** Right after the clip is stored Home renders the preview sentence once. The engine measures the
   clip and refuses one outside 6 to 30 seconds with a plain message; Home then removes the voice and shows that message. A Stack
   that is down does not undo the voice. The first render also fills the engine's per-clip conditioning cache.
4. **Pitch.** After generation, on the engine's output audio, by a formant-preserving shift written with numpy and scipy (both already
   in the engine's pinned environment, so no new dependency). A voice with no pitch (or 0) skips the step entirely. See
   "Pitch, same as the robot" below.
5. **The clip tokenizer, Chatterbox only** (VoxCPM2 needs none; S3TokenizerV2, 495 MB, `mlx-community/S3TokenizerV2` at one commit, sha256 pinned) is fetched on the first
   clip voice, not with the first-run plan, so a household that never makes a voice never pays the disk. The engine loads it
   lazily and says so in `/health` (`cloning`).
6. **Audit.** One line in the hub log per voice made, renamed or removed: the maker's role and the settings (2026-11-05: no person id and no voice id, rule 6a); never the voice's name or the
   clip. The hub has no household audit event type yet (SETTINGS-AUDIT-01 is the open row that would add one).
7. **Role gate (replaced 2026-11-05).** `POST /api/voice/cloned` answers 403 to a guest only; an owner, admin, member, teen and child make a voice.
   Selecting a voice (`/cloned/:id/select`), previewing one and the voice list are open to every member but a guest. A child still does not
   choose their own voice (`assertCanSetTtsVoice`: a parent does, and a parent may now choose a clip voice for a child). Liveliness
   (temperature) and pitch at creation are owner and admin only (rule 8): anyone else sending them gets 400. A parent or admin sees every
   voice with who made it in the Voices manager, can Test it and Delete it (a maker deletes their own); the voice only, never other settings.
   A robot speaks the voice chosen on the robot, whatever the controls level, under the same text floors. The audit line (decision 6) no longer carries a person id.
   Open: a temporary chat's reply read aloud (`/api/tts` with a `turn_id`, through `voiceForTurn`) or a spoken temporary turn still speaks the person's chosen voice, a clip voice included. Temporary chat is adults-only (`canHaveTemporaryChat`), so no minor reaches it; a backlog row is still to be filed.

## Pitch, same as the robot

The session building the robot's own TTS (STACKCHAN ENHANCEMENTS) has a numpy WSOLA shift in the bot repo (`maipai_body/speech/pitch.py`,
formants move with the pitch). The hub does not reuse it: the voice's pitch is applied once, in the Stack, on the PCM before it
leaves the engine, and the robot's replies already come through that same hub speech path, so the robot and Home sound the same
by construction. The bot's own pitch hook therefore stays at 0 for hub-rendered voices (a second shift would double the offset). The
hub's version keeps the formants (envelope correction), measured on the owner's 12 second clip: a request of -1 semitone moved the
median pitch by -0.92 and +2 by +1.98.

## Verified

A real render on the Studio's engine (`mlx-community/chatterbox-turbo-fp16`, mlx-audio 0.5.9, the pinned tokenizer): both owner clips
produced audio (1.3 to 3.9 s for a short sentence, the second request on a clip faster than the first), with temperature 1.05 and a pitch
of -1. That run found that the decoder needs a file extension and has no ffmpeg here, so a new voice must be WAV, MP3 or FLAC.

## The voice manager and Home's default voice (owner ruling, 2026-10-20)

Jesse: the screen for voices should list them with their source (for example Custom), gender and language, let an admin delete one and set
the default, and make "add voice" a modal; the first choice in a list must not read "Default voice" but the name of the voice, and a
default install should bring several voices to choose from.

- Home settings, Voices (owner and admin) is the manager: one row per voice (name, "Home's default" badge, who made it and with which
  liveliness and pitch, Source, Gender, Language), Test, Set as default, Delete (custom voices only, after a confirmation), and an Add voice
  dialog. The personal choosers (Account, Voice and the Voices page) stay as the one-dropdown choice for a person.
- Home's default voice is the household setting `tts.home_voice` (commons `spec-v0.1.200`, admin to write). A person or robot with no choice of
  their own speaks it, a child or teen included (replaced 2026-11-05; a guest gets the engine's built-in voice when the default is a clip voice).
- The first choice of every personal list is that default voice shown by its own name with "(Home's default)". The engine's built-in voice has no
  name of its own yet and reads "Built-in voice"; naming it and installing the starter set stay open under VOICES-09 and VOICES-02.

## Starter voices in Home (VOICES-02, 2026-12-05)

Home's half is the listing and the gate. The Stack lists each starter voice with `source: "starter"` and an `audience` of `all` or `adult`
(pack id `starter-voices`, `backend/src/lib/starterVoices.ts`). Starter voices are offered in every voice picker beside the presets. A child hears a
starter voice unless it is marked `adult`, and never a voice made from a recording. The voice schema now keeps `audience` and `group`
(before, the parser dropped them). The eleven clips, the listening gate and the Models row for the pack are Stack and catalog work.

## Starter voices on VoxCPM2 (2026-12-06, designed voices)

The eleven starter voices (VOICES-02b) are Standard plus ten voices that VoxCPM2 designs from written descriptions. They do not use Chatterbox. Jesse heard the first set
(Chatterbox, donated clips) and said they all had Indian accents. An accent classifier agreed on three of the six donation clones (0.99 "indian" each), so that set is retired and
its votes are archived. A second set cloned VCTK studio clips; Jesse then asked why VoxCPM2's own voices were not used, and that set was replaced the same day.

- **Source.** VoxCPM2 has no named built-in voices. Its Voice Design takes a description in parentheses at the start of the text (gender, age, accent, tone, pace) and no
  reference audio. Each description names a neutral American or British accent and a casual register. No recording of a real person is behind a starter voice, so the pack carries
  no corpus attribution; Home's browsable Voice library still uses VCTK and keeps its CC-BY-4.0 attribution.
- **Design once, then clone.** A design is a new voice on every render, so the Stack designs each slot once in a single render of the three casual sentences, saves that clip as the
  voice's reference (pinned by sha256 when the voice passes), and clones it on every later request. Measured: clones from the saved clip scored 0.93 to 0.99 speaker similarity
  to it (mean 0.98) and two renders of a new sentence agreed at 0.98 to 0.99; designing the same description again scored 0.73 to 0.95 (mean 0.88).
- **Engine.** The Stack lists the starter voices only with the two VoxCPM2 engines (bf16 and the 4-bit Reduced build). With Chatterbox or Pocket in effect the list does not
  include them. A listed voice names the engine in effect, carries no licence (nothing third-party to attribute), and its tag list is empty because VoxCPM2 renders no sound tags.
- **Accent check.** The classifier runs on each designed clip and on its clone. Indian scored 0.001 to 0.003 everywhere. American voices stayed in the North American group.
  Two first designs read as the wrong accent (Lively storyteller as North American, Crisp and neutral as Australian) and were re-designed; Crisp and neutral still drifts to
  Australian on its clone (england 0.98 on the clip, australia 0.87 on the clone), and Lively storyteller's clone fell to england 0.80. That is a signal, not a pass: no voice is `passed`
  until Jesse or a parent listens, and the Stack lists none today.
- **Words.** A speech-to-text read-back found a mean word error of 0.002 on the designed clips and clones. The description is never spoken.
- **Not covered.** How the voices sound to a person; whether the live Stack saves and pins the designed clip (that step is still to build). Chatterbox Turbo remains in the Stack as a
  selectable engine for a household's own clip voices.

Measurements and the listening page: `data-scratch/voices-rework/RESULTS-design.md`.
