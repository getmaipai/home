# Household job queue: order by a score, not by round robin

## What and why

Pictures, videos and music jobs from the whole household wait in one queue. Today it takes jobs in class order and interleaves people round-robin, and a job jumps a whole class after ten minutes. Replace that with a score so the order is smoother and fairer: score the jobs, order by score, and use the oldest waiting job only to break ties. The reasons shown to people ("why am I number 3") must follow the score and must never name another person.

## Behaviour to reach

- `order` sorts by job score. Equal scores are broken by the oldest waiting person. Within one person's own jobs the earlier job stays first.
- Class weight puts pictures ahead of videos ahead of music. Waiting raises a job's score smoothly toward the next class's weight; it no longer jumps a whole class at ten minutes (a video waiting ten minutes does not pass a fresh picture; music reaches the video weight gap exactly at its limit and can be delayed).
- A person who has used a lot recently loses ground to a person who has used little (fair share). A heavy user's repeated videos do not block someone's first picture or first video. Usage is kept in a small in-memory ledger: record usage with a time, read back the last hour, and drop credits older than an hour.
- A job a person put at the head of its class after a requeue stays first, and jobs from a child who hit the daily cap are left out.
- `writePositions` still writes live positions and a rise reason. The reason is now one generic cause: class, aging, fair share or Boost first. It never contains a person's name or id.
- The queue copy table has new reasons for these causes (class first, aging first, fair share first, Boost first). Each produces a line for adults and for children that includes "You are number N now." and names no person.
- The three job stores (pictures, videos, music) pass what the scorer needs.

The three test files hold the exact numbers, names and strings. Many existing expectations in them changed; read the diffs against what the code does today.

## Files most likely involved

- `backend/src/lib/jobs/householdQueue.ts`
- `backend/src/lib/jobs/jobScore.ts`
- `backend/src/lib/jobQueueCopy.ts`
- `backend/src/lib/pictures/jobs.ts`
- `backend/src/lib/videos/jobs.ts`
- `backend/src/lib/music/jobs.ts`

## Make this pass

```
cd backend && bun test tests/householdQueue.test.ts tests/jobQueueCopy.test.ts tests/jobScore.test.ts
```

Do not edit the test files.
