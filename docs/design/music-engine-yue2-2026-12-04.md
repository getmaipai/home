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
