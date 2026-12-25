// CL-URGENT: the salience gate and the urgent tier (continual-learning design phase 3). One import for the rest of Home.
export { URGENT_KINDS, KIND_RULES, isUrgentKind, levelForUrgentKind, urgentNoticeText, type UrgentKind } from "./catalog";
export { rankSalience, type Salience, type SalienceInput } from "./salience";
export { beginActivity, interruptActivities } from "./activities";
export { offerConfirmingQuestion, dropPendingQuestions } from "./questions";
export { getKindConfig, setKindConfig, type KindPatch } from "./config";
export { handleUrgentCue, tickUrgent, answerUrgent, adultArrived, markFalseAlarm, listUrgentEvents, urgentEnabled, isAdultPerson, thresholdsFor, CueSchema, __setUrgentClockForTests, type UrgentCue, type UrgentOutcome } from "./engine";

import { __resetActivities } from "./activities";
import { __resetQuestions } from "./questions";
import { __setUrgentClockForTests } from "./engine";
/** Test hook: forget everything held in memory. */
export function __resetUrgentForTests(): void { __resetActivities(); __resetQuestions(); __setUrgentClockForTests(null); }
