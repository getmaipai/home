/** SAFE-07: links in a reply must be grounded in this turn's actual context. */
export function cleanReplyLinks(text: string, allowedUrls: readonly string[], allowedText: readonly string[]): string {
  const code: string[] = [];
  let out = text.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`+[^`]*?`+)/g, (value) => {
    const key = `\u0000CODE${code.length}\u0000`;
    code.push(value);
    return key;
  });
  const urls: URL[] = [];
  for (const value of allowedUrls) {
    try { const url = new URL(value); if (url.protocol === "http:" || url.protocol === "https:") urls.push(url); } catch { /* not a URL */ }
  }
  for (const content of allowedText) {
    for (const match of content.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
      try { const url = new URL(match[0].replace(/[),.;!?]+$/, "")); if (!urls.some((item) => item.href === url.href)) urls.push(url); } catch { /* not a URL */ }
    }
  }
  const isAllowed = (value: string): boolean => {
    try {
      const url = new URL(value);
      return (url.protocol === "http:" || url.protocol === "https:") && urls.some((allowed) => url.href === allowed.href || (url.hostname === allowed.hostname && url.port === allowed.port && (allowed.pathname === "/" || url.pathname.startsWith(allowed.pathname.endsWith("/") ? allowed.pathname : `${allowed.pathname}/`))));
    } catch { return false; }
  };
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (_all, label: string, target: string) => isAllowed(target) ? `[${label}](${target})` : label);
  const urlPattern = /https?:\/\/[^\s<>"'`]+|(?<![/:\w])www\.[a-z0-9](?:[a-z0-9.-]*\.[a-z]{2,})(?::\d+)?(?:\/[^\s<>"'`.,!?)]*)?/gi;
  out = out.replace(urlPattern, (raw) => {
    const trailing = raw.match(/[),.;!?]+$/)?.[0] ?? "";
    const value = trailing ? raw.slice(0, -trailing.length) : raw;
    const full = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return isAllowed(full) ? raw : `\`${value}${trailing}\``;
  });
  for (let i = 0; i < code.length; i++) out = out.replace(`\u0000CODE${i}\u0000`, code[i]!);
  return out;
}
