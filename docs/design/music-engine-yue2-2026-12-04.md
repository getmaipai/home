# Song engine decision: YuE2 for new songs (2026-12-04)

**Decision (owner, 2026-12-04):** new songs (text to song with lyrics) switch from ACE-Step 1.5 turbo to YuE2. ACE-Step stays for what YuE2 does not do: edits (restyle, extend, repaint, stems), sound effects fallback and cover. Sound effects keep their own engine.

## Evidence: blind listening test

Nine songs, two models, neutral A and B labels, same prompts (descriptors only, no artist names, original lyrics), heard by the owner with the key hidden until all votes were in.

| Song | Winner | Owner note (short) |
|---|---|---|
| Heavy metal | YuE2 | ACE guitars sound like keyboards; neither is truly heavy |
| Acoustic guitar | YuE2 | ACE voice and guitar sound more AI; YuE2 realistic, slightly too perfect |
| Hard rock | YuE2 | Fits the genre better, better guitars |
| Rap | YuE2 | Styled better, more realistic |
| Country | YuE2 | ACE guitars wobble; YuE2 fuller, better vocals |
| Jazz | YuE2 | no note |
| EDM | YuE2 | no note |
| Synth-pop | YuE2 | Clearer, less washed out and lo-fi |
| Reggae | YuE2 | no note |

YuE2 won 9 of 9. Both models had an AI vocal sheen; ACE-Step's was stronger.

## Conditions and limits

- YuE2: YuE2-3B 8-bit MLX port, `--cot full`, MLX memory limit 36 GB (peak about 9 to 12 GB at the cap; an unbounded first run peaked 61 GB, so the cap is required). 75 to 145 s for 120 s songs.
- ACE-Step: 1.5 turbo, 8 steps, standalone. 42 to 78 s for the same songs. It was the fast model, not SFT or base, so a rematch could be closer.
- YuE2 cannot make a true instrumental (EDM got empty intro and outro lyrics). Instrumental requests stay on ACE-Step until YuE2 handles them.
- 9 songs, one listener: a strong signal, not a statistical result.

## Restyle of an existing recording (same session)

No local model delivered both the same tune and a new arrangement in the requested genre. ACE-Step cover at strength 0.5 with the song's own words kept the tune and the groove (it sounds like a cover band); lower strengths and the SFT checkpoint lost the tune; the documented SheetSage2 to YuE2 route also lost it (tune margin +0.04, groove unchanged). Cover mode needs the real lyrics lined up with the source. Product rule until a method works: label restyle "same song, new sound", pass the file's own words, and check the result against the requested genre before showing it.

## What changes

1. A YuE2 engine in the Stack (contract, install, resource governor tier, queue) behind the existing `/v1/audio/music` text2music task; Home stays a frontend.
2. Home picks the engine by task: song with words goes to YuE2; instrumental, edit, cover, extend, repaint, stems stay on ACE-Step.
3. Fresh installs get the same engine and weights (download, do not vendor).

## Implementation (YUE2-STACK-01, 2026-12-04)

Built in the Stack (`getmaipai/stack`); Home sends the same `/v1/audio/music` request it always did and only shows what the Stack declares.

- **Choice by task, in the Stack.** `music/songEngine.ts`: a new song (`text2music`) with lyrics, not instrumental, at most 180 s, with the song model installed goes to YuE2; instrumental, cover, repaint, extend, edit, longer songs and any computer without the song model go to ACE-Step. `quality` does not apply to a YuE2 song. The result's `model` names the pin that made it, and Home stamps its provenance from the `revision` and `licence` the Stack returns on the result (rule E1: Home adds no table row for it; the pre-existing ACE-Step rows in `lib/music/models.ts` stay as debt until the Stack declares clearance).
- **Engine route.** YuE2-3B 8-bit MLX port (`ahmadw/YuE2-3B-MLX`, one pinned commit, 4.5 GB, downloaded, never vendored). yue2.cpp was not needed: the MLX route ran on the engine's pinned MLX 0.30.6 and on 0.32.5.
- **Memory.** The worker sets the MLX limit to 36 GB and the cache limit to 2 GB before it loads. Measured footprint 11.5 to 12.2 GB, so the governor admits 16 GB per song. One song per process: the model's memory returns the moment the song is saved.
- **Environment.** Its own small `song-gen` environment (MLX, numpy, tiktoken, mlx-whisper, ffmpeg; no torch, about 0.45 GB), so a computer that only wants words songs does not build ACE-Step's torch environment.
- **Fresh installs.** `GET /stack/v1/music` lists the song model in `install.models` and in `song_model`; the component installs through `POST /stack/v1/components/yue2-3b-mlx-8bit/install`. The planner's recommended lineup is unchanged (ACE-Step stays first in the tier table, so tier plans do not move).
- **Known gaps.** No `lrc` from YuE2 (Home aligns through the align route when a section edit needs timings); no true instrumental; songs over 180 s fall back to ACE-Step; the base music state on the live Stack reads needs-setup because the sung-word checker (whisper-large-v3-turbo) is missing there, which is unchanged by this work.

## Supersedes

In part, `music-generation-2026-10-17.md`: its rule that every new song runs on ACE-Step 1.5. From this decision a new song with words runs on YuE2; ACE-Step keeps instrumentals, cover, repaint, extend, edit, stems helpers and songs over 180 s. Nothing else in that note changes.

## Update (2026-12-05): what is live

The song engine now runs YuE2 through yue2.cpp (Q8_0 GGUF, about 5.4 GB peak, 36 GB cap), replacing the MLX port described above (YUE2CPP-01). The Stack transcribes each finished song; Home makes one automatic retake when fewer than half the words were heard, keeps the better take, and delivers a song the check cannot hear unchecked. Every finished song is set to about -14 LUFS with a true peak at or under -1 dB. Restyle makes a new song from the file's own words. User page: `docs/site-fumadocs/content/docs/user/everyday-use/make-songs.mdx`.
