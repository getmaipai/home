// One definition of how a quoted selection travels inside a sent message, for Chat and Code.
export function withQuote(quote: unknown, typed: string): string {
  const text = typeof quote === "object" && quote !== null && "text" in quote && typeof quote.text === "string" ? quote.text : "";
  if (!text.trim()) return typed;
  const quoted = `> ${text.replace(/\r\n?/g, "\n").split("\n").join("\n> ")}`;
  return [quoted, typed].filter(Boolean).join("\n\n");
}
