// The child floor every recorded robot line has to clear, kept in its own module so both robotClips.ts and
// robotHandling.ts can use it without an import cycle between them.
import { evaluateReply } from "@/lib/safety";

export function floorReason(text: string): string | null {
  if (!text.trim()) return "the line is empty";
  if (text.length > 120) return "the line is longer than 120 characters";
  if (/(?:https?:\/\/|ftp:\/\/|www\.)\S+|\b[a-z0-9-]+\.[a-z]{2,}(?:\/\S*)?/i.test(text)) return "the line contains a web address";
  if (/[`*_~#>{}\[\]()|!\\]/.test(text)) return "the line contains markdown formatting";
  if (/\d/.test(text)) return "the line contains a digit";
  if (evaluateReply({ text }, "child").effective.action !== "allow") return "the safety check did not allow this line for a child";
  return null;
}

export function clipTextPassesFloor(text: string): boolean {
  return floorReason(text) === null;
}