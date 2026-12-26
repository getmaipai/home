import { isMinor } from "@/lib/audience";

export type ThinkingIcon =
  | "payment"
  | "calendar"
  | "weather"
  | "place"
  | "music"
  | "photo"
  | "video"
  | "document"
  | "mail"
  | "search"
  | "shopping"
  | "travel"
  | "health"
  | "code"
  | "money"
  | "device"
  | "person"
  | "idea";

export interface ThinkingTopicInput {
  tool?: string;
  turns: string[];
  safetyFlagged?: boolean;
  band?: "child" | "teen" | "adult";
  viewerIsOwner?: boolean;
}

// Tool names map by substring, checked in this order.
const TOOL_RULES: Array<{ needles: string[]; icon: ThinkingIcon }> = [
  { needles: ["weather"], icon: "weather" },
  { needles: ["calendar"], icon: "calendar" },
  { needles: ["mail", "email"], icon: "mail" },
  { needles: ["photo", "image"], icon: "photo" },
  { needles: ["music"], icon: "music" },
  { needles: ["video"], icon: "video" },
  { needles: ["place", "map"], icon: "place" },
  { needles: ["library", "file", "document"], icon: "document" },
  { needles: ["search", "web"], icon: "search" },
];

// Keyword categories, checked in this order; first match wins.
const KEYWORD_RULES: Array<{ icon: ThinkingIcon; words: string[] }> = [
  { icon: "search", words: ["search", "find", "lookup"] },
  { icon: "weather", words: ["weather", "rain", "snow", "sunny", "temperature", "forecast"] },
  { icon: "health", words: ["health", "doctor", "medicine", "symptom", "clinic", "appointment"] },
  { icon: "calendar", words: ["schedule", "meeting", "calendar", "friday", "monday"] },
  { icon: "mail", words: ["mail", "email", "inbox"] },
  { icon: "photo", words: ["photo", "photos", "picture", "pictures", "image", "selfie"] },
  { icon: "music", words: ["music", "song", "songs", "jazz", "playlist", "album"] },
  { icon: "video", words: ["video", "videos", "movie", "clip"] },
  { icon: "document", words: ["document", "file", "pdf", "report", "notes"] },
  { icon: "place", words: ["place", "map", "directions", "restaurant", "pharmacy", "address"] },
  { icon: "shopping", words: ["buy", "shop", "shoes", "order", "cart"] },
  { icon: "travel", words: ["flight", "hotel", "trip", "travel", "vacation"] },
  { icon: "money", words: ["budget", "savings", "money", "bank", "salary", "bill"] },
  { icon: "code", words: ["code", "function", "python", "script", "bug", "program"] },
  { icon: "device", words: ["device", "lights", "thermostat", "speaker", "tv"] },
  { icon: "payment", words: ["card", "payment", "pay", "invoice"] },
  { icon: "person", words: ["person", "people", "friend", "family"] },
  { icon: "idea", words: ["idea", "ideas", "brainstorm"] },
];

function tokenize(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}

function iconFromTurns(turns: string[]): ThinkingIcon | null {
  // Only the newest three turns count.
  const recent = turns.slice(-3);
  for (let i = recent.length - 1; i >= 0; i--) {
    const words = tokenize(recent[i] ?? "");
    for (const rule of KEYWORD_RULES) {
      if (rule.words.some((word) => words.has(word))) return rule.icon;
    }
  }
  return null;
}

export function pickThinkingIcon(input: ThinkingTopicInput): ThinkingIcon | null {
  let icon: ThinkingIcon | null = null;
  if (input.tool) {
    const tool = input.tool.toLowerCase();
    for (const rule of TOOL_RULES) {
      if (rule.needles.some((needle) => tool.includes(needle))) {
        icon = rule.icon;
        break;
      }
    }
  }
  if (!icon) icon = iconFromTurns(input.turns);
  if (!icon) return null;
  if (input.safetyFlagged) return null;
  if (input.viewerIsOwner === false) return null;
  if ((input.band !== undefined && isMinor({ age_band: input.band, role: "adult" })) && (icon === "health" || icon === "person")) {
    return null;
  }
  return icon;
}