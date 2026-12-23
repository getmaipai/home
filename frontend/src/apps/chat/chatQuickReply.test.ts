import { expect, test } from "bun:test";
import { quickReplyQuestion } from "@/apps/chat/chatQuickReply";

const yes = [
  "Do you want me to add that to your list?",
  "Done with the milk. Shall I add eggs too?",
  "Should I send it now?",
  "Sure thing.\n\nWant me to set a reminder?",
  "I found two. Would you like me to open the first one?",
  "That is all of it. Is that OK?",
  "Can I move it to tomorrow?",
  "**Do you want me to save this?**",
  "do you want me to continue?  ",
];
const no = [
  "Do you want me to add that to your list.",
  "What time works for you?",
  "Which one do you want me to add?",
  "Here is the list. Do you want me to add that? I can also wait.",
  "Do you like pizza, or should we talk about something else?",
  "Can you tell me more about your trip?",
  "",
  "Quieres que lo agregue a tu lista?",
  "¿Quieres que lo agregue a tu lista?",
  "Voulez-vous que je l'ajoute à votre liste ?",
  "Do you want me to add that to your list? Tell me which one.",
];

test("a plain yes/no confirmation question is detected and returned as the question", () => {
  for (const text of yes) expect(quickReplyQuestion(text)).not.toBeNull();
  expect(quickReplyQuestion("Done with the milk. Shall I add eggs too?")).toBe("Shall I add eggs too?");
});

test("anything else, including other languages, shows no chips", () => {
  for (const text of no) expect(quickReplyQuestion(text)).toBeNull();
});
