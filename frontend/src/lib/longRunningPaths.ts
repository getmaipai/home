/** CHAT-15: calls whose route can wait on a model, a download, a disk copy or an upload for longer than the 30 s default.
 * The one list: `request` gives these no default timer (a caller's own `timeoutMs` still applies). Picked by reading the
 * route handlers in backend/src/routes: generation and render starts that wait for the engine, model and part installs,
 * backups, restores and storage moves, transcription and voice making, reference library jobs, imports, uploads, updates. */
const LONG_RUNNING: RegExp[] = [
  // Installs, downloads and updates (models, parts, packs, the Stack, the app).
  /^\/api\/(install|setup\/install|setup\/engine-install|setup\/coding|setup\/close-apps\/install|setup\/host-tune|setup\/checks\/run)\b/,
  /^\/api\/(engines\/models\/pull|engines\/connection-check|components\/[^/]+\/install|coding\/pieces\/[^/]+\/install|store\/installs|store\/voice-packs|performance\/apps\/install)\b/,
  /^\/api\/(updates|stack\/self-update|host\/models\/[^/]+\/select|ai\/stack\/parts|loras\/stack\/install|repairs\/checks|fit-plan|ai\/jobs\/[^/]+\/fit-answer)\b/,
  // Backups, restores, exports and moving data.
  /^\/api\/(backups|setup\/restore|storage\/(move|cleanup|package-cache)|memory\/export|setup\/storage)\b/,
  // Reference library downloads and its search and preview.
  /^\/api\/reference\/(apply|plan|sets|search|preview|jobs)\b/,
  // Picture, video, film, song, voice and companion generation that waits for the engine.
  /^\/api\/(companions\/[^/]+\/(look|states|pack-job|backstory)|companions\/(describe|draft))\b/,
  /^\/api\/runtime-skills\/try\b/,
  /^\/api\/(music|films|videos|image-edit|voiceover|media-subjects\/from-picture|pictures\/jobs\/[^/]+\/variation)\b/,
  /^\/api\/(voice\/(make|cloned|rank|span-text|hf-token)|voice-prints\/enroll|biometric-prints)\b/,
  // Transcription, captions and podcast processing.
  /^\/api\/(transcripts|transcript-translations|transcript-burn-ins|plugins\/podcasts\/processing)\b/,
  /^\/api\/plugins\/audio\/youtube-music\/(prepare\/|import\b)/,
  // A song's skip ranges come from the engine, which may wait on the network for up to a minute.
  /^\/api\/plugins\/audio\/youtube-music\/skips\//,
  // Imports and uploads.
  /^\/api\/(library\/uploads?|code\/import|conversations\/[^/]+\/workspace)\b/,
  // Searches that wait on the web.
  /^\/api\/(search\/(web-results|address)|setup\/search)\b/,
  // Checks, restarts, scans and runs that wait on a machine, a model or the network (CHAT-15 call-site audit).
  /^\/api\/(health-checks\/run|host\/(restart|engine\/restart|engines\/[^/]+\/restart)|engine-link\/host-key\/scan|price-watches\/[^/]+\/run|turn-schedules\/[^/]+\/run|files\/[^/]+\/recheck-audience|voice\/catalog\/select|talent\/synths\/[^/]+\/credits|setup\/plan|install\/plan|turn\/(prewarm|stream))\b/,
];

export function isLongRunningPath(path: string): boolean {
  const bare = path.split("?")[0] ?? path;
  return LONG_RUNNING.some((pattern) => pattern.test(bare));
}
