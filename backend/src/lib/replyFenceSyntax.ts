import { dataContextHeaderPatternSource } from "./turnMachine/messages.js";

/** Fresh regex per invocation preserves the stateful sticky matcher behavior. */
export function newDataContextHeaderRegex(): RegExp { return new RegExp(dataContextHeaderPatternSource(), "iy"); }
export const PROMPT_DELIMITER_TOKENS = ["<untrusted_data>", "</untrusted_data>", "[untrusted_data]", "[/untrusted_data]"] as const;
export const INCOMPLETE_DATA_HEADER_RE = /^(?:\[(?:remembered|episode|profile|clock|household|subjects|result|search result|document|notification|quoted|attached|project instructions|the robot's camera look|the part of your last reply the person did not hear|page|opening))/i;
