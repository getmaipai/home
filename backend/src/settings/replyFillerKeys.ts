// REPLY-FILLER-01: the household switch for the filler guard on the robot's spoken replies (lib/replyFiller.ts). On by default.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const REPLY_FILLER_KEY = "robot.trim_reply_filler";

export const REPLY_FILLER_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: REPLY_FILLER_KEY, scope: "household", selector: "boolean", default: true,
    label: "Keep spoken replies free of filler",
    help: "The robot leaves out praise openers like Great question, and closing offers like Is there anything else, when it speaks. Turn it off to hear the model's words as written.",
    level: "advanced", lives_in: "household.ai_advanced_voice", honoured_by: ["home"],
  }),
];
