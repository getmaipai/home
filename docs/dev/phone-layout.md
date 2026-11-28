# Phone layout rules

**PHONE-NAV-CLEAR-01.** On a phone the floating bottom nav (`data-slot="phone-nav"`) sits over the
foot of the page. Every page body (`rail-body`) keeps bottom padding of 6 rem plus the safe-area
inset so the last content scrolls clear of it, and 7 rem when the mini player is also showing.
The rule lives in `frontend/src/shell/tokens.css` and is pinned by
`frontend/src/shell/miniPlayerClearance.test.ts`. A page that must fill the screen (chat) sets its
own composer clearance and is the only exception. Never add per-page bottom padding to dodge the
nav; fix the shared rule.
