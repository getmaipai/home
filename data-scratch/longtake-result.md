# Long-take Max extend result

Implemented Row F53 in `backend/src/lib/videos/longTake.ts`.

For Max takes after the first part, Home checks `qualities.ltx25max.extend` and the reported `extend_seconds` range. If both are available, it stages the preceding part, starts a regular Home video job with the shared Max extension body (`source_video` and `extend_seconds`), and waits through the ordinary job watcher. The Stack extension includes the source clip, so Home trims off the preceding part's duration with the existing Stack `trim` operation and stores the new tail as the next part. That keeps the final cut from repeating source footage.

If the capability or range is missing, staging, submit/poll, or tail trimming fails, the part falls through to the existing last-frame continuation. The extended job has already gone through the ordinary finished-video checks before its new tail is adopted. A retried part with a new seed also uses last-frame continuation.

The shared request-shape helper in `editTool.ts` is used both by the existing edit tool and long-take jobs. The local video client exposes `submitVideo` with `source_video` and `extend_seconds`; Stack's `ltx25Edit.ts` describes the append operation. There is no `backend/src/lib/stackEngine/` directory in this checkout.

Assumption: the part's planned duration is the desired extension amount, clamped to the Stack's reported allowed range. Tail trimming uses the previous source duration and the extension job's reported total duration.

Verification: `bun test tests/videoLongTake.test.ts` (11 pass); `bash scripts/test-changed.sh` (PASS, 25 files); backend `bun run tsc --noEmit` (clean); ledger grep for `extend_seconds` (matched).
