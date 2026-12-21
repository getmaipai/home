export function closedBrowserPayload(note: { id: string; title: string; body: string; url: string }): { id: string; title: string; body: string; url: string } {
  const safeUrl = note.url.startsWith("/") && !note.url.startsWith("//") && !note.url.includes("?") && !note.url.includes("#") && !/[\\\s\x00-\x1f]/.test(note.url)
    ? note.url
    : "/activity";
  return { id: note.id, title: "MaiPai Home", body: "Something is waiting for you.", url: safeUrl };
}