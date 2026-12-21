import type { TurnTrace } from "@maipai/spec/gen/ts/turn-trace.js";

/** ROBOT-TRACE-01: the stages a robot may report about itself over the duplex socket. */
export const ROBOT_STAGES: readonly TurnTrace["stages"][number]["stage"][] = ["robot_received", "robot_play_started", "robot_play_finished", "robot_action"];
