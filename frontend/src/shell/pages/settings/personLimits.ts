export const PERSON_LIMIT_GROUP_IDS = ["person.allowance", "person.storage"] as const;
export const PERSON_TOPIC_GROUP_IDS = ["person.topics"] as const;
/** The per-child picture setting a guardian sets on the child's Limits tab. */
export const PERSON_KID_PICTURES_GROUP_IDS = ["person.likeness"] as const;
export const PERSON_KID_PICTURES_KEYS = ["generation.kid_enabled"] as const;
/** Daily-minutes limits nothing measures yet, so no screen draws them: a control that does nothing misleads a parent.
 * The keys and stored values stay. Take one off this list in the change that starts measuring it. */
export const UNMETERED_LIMIT_KEYS: readonly string[] = [
  "allowance.family.daily_minutes", "allowance.fun.daily_minutes", "allowance.health.daily_minutes", "allowance.home.daily_minutes",
  "allowance.info.daily_minutes", "allowance.learning.daily_minutes", "allowance.robot_body.daily_minutes", "allowance.utilities.daily_minutes",
];
