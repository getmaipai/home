# One builder for the film rough cut, with a voiced preview

## What and why

Home builds a storyboard video ("rough cut") from a film plan's stills. Today the logic lives in `animatic.ts` and is silent only. Make one module, `backend/src/lib/films/roughCut.ts`, the single builder of the Stack's rough-cut request, and add a voiced preview: the shots' lines are spoken, each in its own audio file, and the preview is kept only if it passes its checks. The old silent storyboard keeps working with the same lengths, motion words, captions and plain failure lines; `animatic.ts` and the other callers should use the new module instead of their own copies.

## Behaviour to reach

- The silent request: audience `adult`, each shot keeps its seconds and motion words, the shot's line becomes its caption cut to 200 characters, and there is no `lines` field at all. A shot with no line has no caption.
- The voiced request must parse as the Stack's rough-cut request shape: one entry per spoken line (with the shot id), and one voice entry per speaker. A shot whose line is spoken has no caption; a shot whose line was dropped keeps its words as the caption.
- `voicedScript(actor, plan)` builds the script and a count of dropped lines. A line the maker's text gate refuses is dropped and counted; the rest stay. A made-up character gets a voice entry with only the speaker name. A real subject made from photos with no linked person is assumed to be a minor, so its voice entry carries `minor: true` and no address. `assumedMinor` decides this from the cast's own minor flag, the real flag and the person link: a person that cannot be found or has no readable age band counts as a minor; a found adult does not.
- `runRoughCutJob` runs one Stack job and returns the file bytes, the length in seconds and the wall time. Failures give one plain line: a Stack that refuses the job as unknown gives the "update the engine" line; a failed job uses the Stack's own plain sentence when it is one, and the general line when it looks like a path or error code; an unreadable output file and a job that never finishes (the job is cancelled) each have their own line.
- `makeRoughCut` with `voiced: true`: the Stack must list the `media.rough_cut` kind, otherwise nothing is sent and the result is the "not available yet" line. Teens and children are refused with "That film is not available to you." and nothing is sent. A passing preview is stored with each line's own audio saved as a file, the result note mentions lines left out when some were dropped, and the sent request never contains a dropped line's text. The preview can be found again with `latestVoicedPreview`; its line audio paths become local file content paths.
- A failed check, a check that could not run, and a gate that withholds the video each produce a plain line ("did not pass its check", "could not be checked", the gate's own line) and nothing is kept.

The test file has every exact name, string and fixture. Read it first.

## Files that may be edited

- `backend/src/lib/films/animatic.ts`
- `backend/src/lib/films/pageFilm.ts`
- `backend/src/lib/films/roughCut.ts` (new)
- `backend/src/lib/films/verifyFinished.ts`
- `backend/src/lib/films/voicedPreview.ts` (new)
- `backend/src/lib/films/voicedRows.ts`
- `backend/src/lib/media/videoCreateApp.ts`

## Make this pass

```
cd backend && bun test tests/filmRoughCut.test.ts
```

Do not edit the test files. Do not commit. Do not run any git command.
