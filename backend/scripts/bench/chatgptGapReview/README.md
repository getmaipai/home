# ChatGPT gap blind review page

A static page for judging two anonymous answers side by side. No model, no network, no libraries.

- Put the pairs in `pairs.json` next to `index.html`: an array of `{id, question, a, b}`. Without it the page shows `dummy-pairs.json` under a "dummy data" banner.
- Serve this folder, since browsers block `fetch` on `file:` pages: `python3 -m http.server 8099` here, then open `http://localhost:8099/`.
- Keys: 1 answer 1 (left) better, 2 answer 2 (right) better, 3 tie, 4 to 9 and 0 toggle tags, Backspace undo, arrows move between pairs.
- Which answer sits on the left is random per pair id and stored in localStorage, so a reload keeps it. The page never shows which model wrote which.
- "Export votes" downloads `votes.jsonl`: `{"id","choice":"A|B|tie","left":"A|B","tags":[],"ms","ts"}`. `choice` uses the original labels, not the screen side.
- `truth` and `planted` fields (in the dummy data) are ignored by the page; `plantedAccuracy` in `votes.js` counts planted pairs voted correctly.
- Vote logic lives in `votes.js`, shared by the page and `review.test.ts`. Run: `cd backend && bun test ./scripts/bench/chatgptGapReview/review.test.ts`.
- Answers are set with `textContent`, so pasted markup stays text.
