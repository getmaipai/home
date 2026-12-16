# Reply alerts for a child or teen (2026-12-16)

A reply alert is a fixed-words notice that someone answered mail the person sent. No model writes it and it carries no mail text.

## Rule
`access.reply_alerts` is off by default for a child and a teen and on for an adult; an admin may override it for one person (C3). With it, the person's own `mail.reply_alerts` switch appears and is still off until turned on. Without it there is no switch (C10). A guest never has it. The morning note is unchanged (adults only).

## Supersedes
Owner decision Q2's "no admin switch" for this feature only, per conflict 3 of the gap note: a teen has no linked mail unless an admin's override allows it. Q3 (no model-started message to a child) holds as the child's default.

Architect verdict (2026-12-16): conditions applied.
