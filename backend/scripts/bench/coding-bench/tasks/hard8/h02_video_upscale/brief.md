# edit_video: a new "upscale" change (2x sharpen)

## What and why

The `edit_video` tool changes a finished clip (trim, join, reframe, grade and so on). Add one more change, `upscale`, which sharpens a clip to twice its size through the Stack's media edit job. While it runs, the video card should show the real progress the Stack reports.

## Behaviour to reach

- `change: "upscale"` is a valid change in the tool's declared arguments, in the package manifest's list of changes (the order is checked by an existing test).
- It sends the Stack exactly one operation: an upscale with factor 2. The source clip is kept; the result is a new version of the clip, not a replacement.
- Before any job is submitted it refuses a clip longer than a minute (tell the person to trim it first) and a clip that is already 2048 pixels wide (it would make a very large file). Nothing is sent to the Stack in either case.
- The reply when it starts gives a rough time estimate and says the video card shows progress.
- While the job runs, the job's percent follows the percent the Stack job reports, and the running phase is labelled "sharpening".
- If the Stack job fails with a reason, the person sees "I couldn't change that video." followed by the Stack's reason.
- It goes through the same adult editor gate as the other edit_video changes: children, teens and guests are refused the same way they are for the other changes, and nothing is sent.

Exact wording and numbers are in the tests. Read `videoUpscale.test.ts` and the small change to `videoEdit.test.ts` first; the shared Stack fake in `videoEditStackFixture.ts` is already updated to report a progress percent.

## Files most likely involved

- `backend/packages/edit_video/manifest.json`
- `backend/src/lib/videos/editPlan.ts`
- `backend/src/lib/videos/editTool.ts`
- `backend/src/lib/videos/jobs.ts`
- `backend/src/lib/videos/stackEdit.ts`

## Make this pass

```
cd backend && bun test tests/videoEdit.test.ts tests/videoUpscale.test.ts
```

Do not edit the test files or the fixture.
