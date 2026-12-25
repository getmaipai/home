// HOME-03: the typed house action a plan step may ask for. Zod only, so the task runner can import it without the house modules.
import { z } from "zod";

const name = z.string().trim().min(1).max(80);
const text = z.string().trim().min(1).max(300);
/** The one typed shape a plan step may ask for. Closed: an unknown kind or an extra field fails the parse. */
export const HouseActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("scene"), name }).strict(),
  z.object({ kind: z.literal("device"), name, action: z.enum(["turn_on", "turn_off"]) }).strict(),
  z.object({ kind: z.literal("routine"), name }).strict(),
  z.object({ kind: z.literal("reminder"), text }).strict(),
  z.object({ kind: z.literal("announce"), text }).strict(),
]);
export type HouseAction = z.infer<typeof HouseActionSchema>;
export const NOT_ON_ITS_OWN_LINE = "I can only run a home scene, or turn a named light or switch on or off, on my own in a task. I left that one for you to do or to ask me in Chat.";
export const ADULT_ONLY_LINE = "Only an adult can have a task act on the house.";

