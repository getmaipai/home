# Memory ladder: quit listed apps before lowering chat, reopen them after the job

## What and why

When a big job (a video, say) does not fit in free memory, the admission ladder lowers chat to make room. Before it does that, it should politely quit the apps the owner listed as safe to close (a browser, a music player), then reopen them when the job ends. The Mac app helper does the quitting and reopening. The admin Status page also needs plain lines saying what was closed.

## Behaviour to reach

A new module decides and records this; the ladder calls it.

- Which apps may be closed: only apps on the "always close" list, never one on the "never" list, never the frontmost app, and never an app used in the last two minutes. Biggest first.
- Which set to close: the smallest set of those apps whose memory covers the shortfall. If everything closable together still cannot cover it, close nothing.
- Closing: with mode `off` nothing is closed. With `automatic` the helper is asked to quit each chosen app. An app that asks to save (does not quit) is left open and reported. The module reports only counts and bytes of what was closed; the job record holds no app names.
- Reopening: when the job ends, closed apps are reopened, except apps on the "do not reopen" list, and the settings switch `reopen` can turn it off.
- Status lines (`closedAppsLines`): one line per closed app group saying what was closed and that it reopens when the job is done; one line for an app that asked to save and was left open; after reopening the first line reads that the apps were closed for the job and reopened.
- In the ladder (`fitForAdmission`), listed apps are closed before chat is lowered, the memory they freed counts toward the job, and the summary of what was applied reports `closed_apps` and `closed_bytes` and never an app name. The close settings arrive with the profile source, and the helper is passed in. If closing cannot cover the shortfall, nothing is closed and chat is lowered as before.

The test file has the exact types (`CloseHelper`, `CloseSettings`, `HelperApp`), function names and strings, and an end-to-end ladder case using a profile source. Read it first.

## Files most likely involved

- `backend/src/lib/jobs/closeApps.ts` (new)
- `backend/src/lib/appHelperClient.ts`
- `backend/src/lib/jobs/admissionFit.ts`
- `backend/src/lib/jobs/liveFit.ts`
- `backend/src/lib/jobs/profileSource.ts`
- `backend/src/lib/jobs/householdQueue.ts`

## Make this pass

```
cd backend && bun test tests/closeApps.test.ts
```

Do not edit the test file.
