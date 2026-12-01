# Place and prop look sheets through the Stack (PLACE-SHEET-01e)

Capturing the look of a place or a prop (`captureLook`, `backend/src/lib/castLook.ts`) can build the reference sheet with the Stack's `character_sheet` job instead of Home's one sheet builder: the Stack makes several views of the place or prop (kind `place` or `object`) and composes one sheet (`compose: true`).

On by default (2026-12-02). It runs when all of these hold:
- `MAIPAI_LOOK_SHEET_VIA_STACK` is not `0`,
- the subject is a place or a prop,
- the Stack's catalog lists `character_sheet` as available and names `compose` in its request fields (an older Stack does not).

Otherwise `captureLook` builds the sheet with `films/sheetMaker` exactly as before. A character is never sent to the Stack path.

What stays Home's: who may capture a look (the cast rules in `castLook`), the age check and the finished-picture gate on the composed sheet (`checkImages` then `gateFinished`, kind `picture`) before it is stored or shown, and every plain line. A gate refusal, a gate that errors, a Stack refusal, a sheet still running and a missing composed file all end the capture and store nothing (fail closed). A picture that is not adult-only is made on the Stack's all-ages list (`audience: "minor"`), like every Home picture (rule E6).

Code: `backend/src/lib/stackLookSheet.ts` (the maker, with a test seam), `makeSheetJob` and `fetchStackPicture` in `backend/src/lib/pictures/stack.ts`. Tests: `backend/tests/stackLookSheet.test.ts` with a fake Stack.

The Stack makes the sheet in the background (SHEET-ASYNC-01): Home asks with `wait: 0`, gets a sheet job id, and polls `GET /stack/v1/jobs/make/{id}` every 3 seconds (up to an hour) until `done` or `failed`. Panels are made one after another on the shared GPU, so a sheet takes minutes. A Stack without the background job answers without a `sheet-` id; Home then builds the sheet with `films/sheetMaker` as before (`StackSheetUnsupported`). A Stack that restarted mid-sheet loses it; the capture says so and the person can try again. A place with 3 to 4 pictures sends them all as references, so the views are drawn from every one.

Characters: the character look sheet (`films/sheetMaker`, `drawViews`) draws a clean front, a three-quarter and a side view from the portrait (the face check applies to the front only), next to the original and its face close-up.
