# Phone layout rules

**PHONE-NAV-CLEAR-01.** On a phone the floating bottom nav (`data-slot="phone-nav"`) sits over the foot of the page. The kit publishes
`--phone-nav-offset` (tokens.css in commons ui) and every page body pads by it, so the last content scrolls clear of the nav. A page never
adds its own bottom padding to dodge the nav, and Home's stylesheet never styles a kit layout part (RULES.md rule 9): a layout need is an
additive kit change. The mini player rule (`miniPlayerClearance.test.ts`) is the one baselined exception.

**IMMERSIVE-01.** The phone Now Playing screen is the whole screen. The audio `Player` marks `<html data-immersive-player>` while it is up, the kit
stylesheet hides the app header and section tabs, and Home draws only the round Back button (`ImmersivePlayerBack.tsx`).
