# Chat waiting bubble with a topic icon (CHAT-THINK-ICON)

Status: decided 2026-12-22 (owner). Page type: design record.

**Summary.** While the assistant prepares a reply, the chat shows a small grey bubble with three animated dots. When the topic is known, one small icon from a closed set of 18 sits left of the dots in the same bubble. It appears before the first token and during tool phases, and goes away when text streams.

## Decisions

- **Closed set, no model call.** Names: payment, calendar, weather, place, music, photo, video, document, mail, search, shopping, travel, health, code, money, device, person, idea. Unknown topic means dots only; `idea` is used only when a tool or intent is known but has no better icon.
- **Source, in order:** (1) the active tool or intent of the turn (web search, weather, calendar, library, photo, mail...); (2) a small deterministic keyword map over the user's last message, then the previous three turns; (3) none.
- **Kit.** `TypingIndicator` in `@maipai/ui` gets an additive `icon` prop (the closed set). No className on the Element, tokens only, reduced motion respected (rule 9).
- **Safety and privacy.** No icon when a safety gate flagged the turn or the viewer is a child or teen and the topic is health or person (dots only). The picker runs on the viewer's own thread in the viewer's own browser; nothing about a topic is stored or sent.
- **Surfaces.** Main chat, the coding workspace chat and the companion pane use the same picker and the same bubble.
- **Home today** has no dots bubble (the waiting state is the reasoning row); the bubble is added for the gap between send and first token.
