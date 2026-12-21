type Source = { title: string; url: string };

function escapeTitle(title: string): string {
  return title.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function encodeUrl(url: string): string {
  return url.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export function researchReportText(input: {
  goal: string;
  answer: string;
  sources: readonly Source[];
}): string | null {
  const goal = input.goal.trim();
  const answer = input.answer.trim();
  if (answer.length === 0) return null;

  const seen = new Set<string>();
  const lines: string[] = [];
  for (const source of input.sources) {
    const url = source.url.trim();
    if (!/^https?:\/\//i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const title = source.title.trim();
    const label = title.length > 0 ? escapeTitle(title) : url;
    lines.push(`- [${label}](${encodeUrl(url)})`);
  }

  let text = `# ${goal}\n\n${answer}`;
  if (lines.length > 0) {
    text += `\n\n## Sources\n\n${lines.join("\n")}`;
  }
  return text;
}
