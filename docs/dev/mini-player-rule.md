# When the mini player shows

**MINI-FULL-01.** The docked mini bar and a full player never show together. One media element
sits in one player only, so a bar over a page player left the page's Play button showing Play
while the sound played. The bar hides when the page is the item's play page (`onPlayPageOf`) or
when any full player (`[data-slot="player"]` that is not `data-layout="mini"`) is mounted
anywhere on the page. Leaving the page brings the bar back. Code: `useFullPlayerOnPage` in
`frontend/src/shell/GlobalMiniPlayer.tsx`; test: `GlobalMiniPlayerFull.test.tsx`. A new page that
embeds a full player needs nothing more; do not add per-page hiding.
