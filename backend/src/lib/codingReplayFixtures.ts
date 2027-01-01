// The files the dev workbench's demo Code sessions changed, with their unified diffs. One definition: the dev seed (scripts/seedCodeDemo.ts) builds each session's
// changed-file list and counts from it, and the replay agent's Changes answer (lib/codingReplay.ts) returns the same diff. No imports, so scripts may use it.
// Only example names and relative paths appear here.

const file = (path: string, header: string, body: string[]): string => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, header, ...body].join("\n");

export const REPLAY_FILE_DIFFS: Record<string, string> = {
  "src/notes/sortNotes.ts": file("src/notes/sortNotes.ts", "@@ -12,7 +12,7 @@ export function sortNotes(notes: Note[]): Note[] {", ["   return [...notes]", "-    .sort((a, b) => a.createdAt - b.createdAt);", "+    .sort((a, b) => b.createdAt - a.createdAt);", " }"]),
  "src/notes/sortNotes.test.ts": file("src/notes/sortNotes.test.ts", "@@ -20,3 +20,8 @@ describe(\"sortNotes\", () => {", ["   });", "+  test(\"puts the newest note first\", () => {", "+    const notes = [{ id: 1, createdAt: 1 }, { id: 2, createdAt: 3 }, { id: 3, createdAt: 2 }];", "+    expect(sortNotes(notes).map((n) => n.id)).toEqual([2, 3, 1]);", "+  });", " });"]),
  "src/header/Header.tsx": file("src/header/Header.tsx", "@@ -5,6 +5,8 @@ export function Header() {", ["   return (", "-    <header className=\"header\">", "+    <header className=\"header\" data-theme={theme}>", "+      <Logo variant={theme === \"dark\" ? \"light\" : \"dark\"} />", "       <Nav />", "     </header>"]),
  "src/header/header.css": file("src/header/header.css", "@@ -1,4 +1,9 @@", [" .header {", "-  background: #ffffff;", "+  background: var(--header-bg);", "+}", "+", "+.header[data-theme=\"dark\"] {", "+  --header-bg: #1b1b1f;", " }"]),
  "src/header/Header.test.tsx": file("src/header/Header.test.tsx", "@@ -9,3 +9,5 @@ test(\"renders the nav\", () => {", ["   expect(screen.getByRole(\"navigation\")).toBeTruthy();", "+  render(<Header theme=\"dark\" />);", "+  expect(screen.getByAltText(\"Logo\").getAttribute(\"src\")).toContain(\"light\");", " });"]),
  "src/tags/TagsScreen.tsx": file("src/tags/TagsScreen.tsx", "@@ -3,4 +3,4 @@ export function TagsScreen() {", ["-  return <h1>Tags</h1>;", "+  return <h1>Labels</h1>;", " }"]),
  "src/footer/Footer.tsx": file("src/footer/Footer.tsx", "@@ -8,7 +8,7 @@ export function Footer() {", ["-  <a href=\"/about-us\">About</a>", "+  <a href=\"/about\">About</a>", "-  <a href=\"/contact-us\">Contact</a>", "+  <a href=\"/contact\">Contact</a>", " </footer>"]),
  "src/gallery/gallery.css": file("src/gallery/gallery.css", "@@ -2,3 +2,5 @@ .gallery {", ["-  display: block;", "+  display: grid;", "+  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));", "+  gap: 12px;", " }"]),
  "src/gallery/GalleryGrid.tsx": file("src/gallery/GalleryGrid.tsx", "@@ -0,0 +1,6 @@", ["+export function GalleryGrid({ images }: { images: { id: string; src: string; alt: string }[] }) {", "+  return (", "+    <div className=\"gallery\">", "+      {images.map((i) => <img key={i.id} src={i.src} alt={i.alt} loading=\"lazy\" />)}", "+    </div>", "+  );"]),
  "scripts/resize-gallery.ts": file("scripts/resize-gallery.ts", "@@ -0,0 +1,4 @@", ["+import sharp from \"sharp\";", "+", "+// Resize every gallery image to 1200 pixels wide.", "+export const resize = (input: Buffer) => sharp(input).resize({ width: 1200 }).toBuffer();"]),
  "CHANGELOG.md": file("CHANGELOG.md", "@@ -1,3 +1,7 @@", [" # Changelog", "+", "+## 1.4.0", "+- Notes sort newest first.", "+- Pinned notes stay on top.", " "]),
  "src/notes/smoke.test.ts": file("src/notes/smoke.test.ts", "@@ -0,0 +1,3 @@", ["+import { expect, test } from \"bun:test\";", "+import { sortNotes } from \"./sortNotes\";", "+test(\"smoke: sorting an empty list returns an empty list\", () => expect(sortNotes([])).toEqual([]));"]),
};

/** Messages waiting in the demo worker's queue, by session id, oldest first (dev seed only: the chips above the composer). */
export const REPLAY_QUEUED_MESSAGES: Record<string, string[]> = {
  "csess-demoactive": ["Also keep pinned notes at the top", "Add a test for notes created on the same day", "When that is done, update the changelog with a line about the new order", "Check the empty list still shows its hint"],
};

/** The changed files of each demo session, by session id. A session not listed changed nothing. */
export const REPLAY_SESSION_FILES: Record<string, string[]> = {
  "csess-demoactive": ["src/notes/sortNotes.ts", "src/notes/sortNotes.test.ts"],
  "csess-demodone": ["src/header/Header.tsx", "src/header/header.css", "src/header/Header.test.tsx"],
  "csess-demoidlea": ["src/tags/TagsScreen.tsx"],
  "csess-demohandoff": ["src/footer/Footer.tsx"],
  "csess-demopara": ["src/gallery/gallery.css"],
  "csess-demopara1": ["scripts/resize-gallery.ts"],
  "csess-demopara2": ["src/gallery/GalleryGrid.tsx", "src/gallery/gallery.css"],
  "csess-demopara3": ["src/gallery/gallery.css"],
  "csess-demoparb": ["CHANGELOG.md"],
  "csess-demoparb1": ["CHANGELOG.md"],
  "csess-demoparb2": ["src/notes/smoke.test.ts"],
  "csess-demopr": ["src/notes/sortNotes.ts", "src/notes/sortNotes.test.ts"],
};

/** Added and removed lines of one unified diff (the header lines do not count). */
export function diffCounts(diff: string): { additions: number; deletions: number } {
  let additions = 0; let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions++; else if (line.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}

/** The made-up usage readings the demo hub shows for an outside worker, so the usage screens can be looked at with no account. */
export function replayWorkerOffer(worker: "claude-code" | "codex"): { state: "ready"; line: null; models: never[]; efforts: never[]; current: { model: null; effort: null }; limits: { exhausted: false; windows: { window: string; label: string; used_percent: number; window_minutes: number; resets_at: null }[] } } {
  const windows = worker === "claude-code"
    ? [{ window: "seven_day", label: "Weekly", used_percent: 41, window_minutes: 10080, resets_at: null }]
    : [{ window: "5 hour", label: "5 hour", used_percent: 12, window_minutes: 300, resets_at: null }, { window: "weekly", label: "Weekly", used_percent: 63, window_minutes: 10080, resets_at: null }];
  return { state: "ready", line: null, models: [], efforts: [], current: { model: null, effort: null }, limits: { exhausted: false, windows } };
}

/** What the Changes tab reads for a demo session: its files with counts, and their diffs joined. */
export function replayChangesOf(sessionId: string): { available: boolean; files: { path: string; additions: number; deletions: number; binary: boolean }[]; diff: string; truncated: boolean } {
  const paths = REPLAY_SESSION_FILES[sessionId] ?? [];
  return { available: true, files: paths.map((path) => ({ path, ...diffCounts(REPLAY_FILE_DIFFS[path]!), binary: false })), diff: paths.map((p) => REPLAY_FILE_DIFFS[p]!).join("\n"), truncated: false };
}
