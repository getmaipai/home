export function secondAnswerLine(state: "open" | "answered" | "expired"): string | null {
  switch (state) {
    case "answered":
      return "That was already answered on another device.";
    case "expired":
      return "That question has timed out. Ask again if you still want it.";
    case "open":
      return null;
  }
}