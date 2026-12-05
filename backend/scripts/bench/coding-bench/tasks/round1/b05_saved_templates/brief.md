# Saved templates: save, rename, share and delete a template from a finished clip

## What and why

People can already pick built-in templates when making a video or picture. Add templates a person saves from one of their own finished clips or pictures. A saved template is private to its owner until they share it with the home. It carries a content rating so teens, children and the household's adult-style setting filter it the same as built-ins. A locked adult-only source makes a locked template. Template names and words never keep a cast member's name.

## Behaviour to reach

- A new table `saved_templates` (columns: id, owner person id, kind, title, summary, category, audience, prompt, settings, aspect, shared with, lock, created at, updated at, hlc, provenance), its migration `0202_saved_templates`, journal entry and schema definition. The migration also creates an index on owner and an index on shared with. Test setup clears this table before people. Deleting a person deletes their saved templates and their rating stamps.
- `POST /api/media-templates` with a source (`clip` or `picture`, plus the job id) and a title saves a template and answers 201 with the template: the words, an `audience` of all-ages or adult-only, the owner's id, empty `references` and `styles`, no model name anywhere, no `shared_with`, and a worked-out content rating. The clip's settings (such as seconds) ride along in the stored settings. Optional `words` replace the prompt.
- Cast names (the owner's cast subjects) in the words and in the title become blanks as whole words only, so a name inside a longer word is left alone: the prompt gets `{{cast_1|Person|a person from your cast}}`, `{{cast_2|...}}` in order of appearance, and the title says "someone". The name is stored nowhere.
- Refusals: words with a photo blank or a broken blank are 422; an empty title is 400; a clip that is not the caller's, does not exist or is not done is 404; no sign-in is 401.
- `PATCH /api/media-templates/:id` renames (re-rating the title and words together and never lowering the stamp; a template whose stamp was lost stays unrated) or sets `shared_with` to `household` or null. Only the owner can change it; anyone else gets 404. When the owner cannot open the template because the adult lock is closed, rename and share answer 404 with none of the words. A child cannot share (403, code `share_children_off`). A locked template cannot be shared (403, code `share_locked`).
- `DELETE /api/media-templates/:id` answers 204 and removes the row and its stamp; a second delete is 404.
- `listTemplates` merges saved rows with the built-in list: private ones only for the owner, shared ones for the household (a guest never sees them), then filtered by the viewer's ceiling and the household adult-style setting (restricted hides adult-only from adults too). A template with no stamp is hidden from teens and children. A locked one is absent until the owner presents an unlock. Words that trip the minor floor rate X and are adult-only.
- `resolveTemplate(actor, id)` returns a saved template for its owner, null for another person's private one, and the shared one for everyone. Make-a-video with `template: id` uses a saved template's words and settings.

The test file holds the exact names, status codes and strings. Read it first.

## Files that may be edited

- `backend/src/db/migrations/0202_saved_templates.sql` (new)
- `backend/src/db/migrations/meta/_journal.json`
- `backend/src/db/schema.ts`
- `backend/src/lib/hlc.ts`
- `backend/src/lib/media/savedTemplateActions.ts` (new)
- `backend/src/lib/media/savedTemplates.ts` (new)
- `backend/src/lib/media/templates.ts`
- `backend/src/lib/personLifecycle.ts`
- `backend/src/lib/pictures/make.ts`
- `backend/src/lib/pictures/tool.ts`
- `backend/src/lib/videos/make.ts`
- `backend/src/routes/mediaTemplates.ts`

The drizzle snapshot `backend/src/db/migrations/meta/0202_snapshot.json` is generated and huge; skip it if the test database builds without it.

## Make this pass

```
cd backend && bun test tests/savedTemplates.test.ts
```

Do not edit the test files. Do not commit. Do not run any git command.
