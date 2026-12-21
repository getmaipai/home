# STEER-04: edit values on an approval card

An open chat approval card may expose existing plain string and finite number arguments as editable fields. The user sees the original values, may change them, and sends the changed keys with the card's approval. Unchanged values are omitted from the additive `ask_answer.edit` payload.

The server validates the card id, actor, expiry, surface and current approval decision before merging edits. Only keys displayed by the card may change; action and target fields remain fixed. The existing tool policy path receives the merged arguments and reruns actor, age and permission checks before execution. The pending card is atomically claimed so a replay cannot execute the action twice. Denial and existing `ask_answer` forms keep their established wire shapes.

The reply includes a short receipt naming each changed field and its previous and confirmed value. Form cards continue to submit their existing `values` payload.
