import { i18n } from "@lingui/core";

/** SCHED-02 starter tasks: choosing one only fills the form; nothing saves until Save. Days are ISO weekdays, none means every day. */
export type TaskPreset = { id: string; text: string; time: string; days: number[] };

export const TASK_PRESETS: TaskPreset[] = [
  { id: "meals", text: "Plan this week's dinners from what we usually like, and list what to buy.", time: "17:00", days: [7] },
  { id: "bills", text: "Check my mail for bills due in the next seven days and list each with its amount and due date.", time: "08:00", days: [1] },
  { id: "school", text: "Summarize today's school mail: dates, forms to sign and anything I need to bring.", time: "15:30", days: [1, 2, 3, 4, 5] },
  { id: "trip", text: "Make a checklist for my next trip on the calendar: packing, bookings to confirm and documents to bring.", time: "18:00", days: [4] },
  { id: "weekend", text: "Suggest three things to do this weekend near home that suit the whole family, with times.", time: "16:00", days: [5] },
];

export const presetLabel = (id: string): string => ({
  meals: i18n._({ id: "Weekly meal plan", message: "Weekly meal plan" }),
  bills: i18n._({ id: "Bills due", message: "Bills due" }),
  school: i18n._({ id: "School mail digest", message: "School mail digest" }),
  trip: i18n._({ id: "Trip checklist", message: "Trip checklist" }),
  weekend: i18n._({ id: "Weekend ideas", message: "Weekend ideas" }),
})[id] ?? id;
