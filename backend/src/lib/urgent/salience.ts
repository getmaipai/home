// CL-URGENT: the salience gate ("Every change in working memory is ranked, first match wins"). Safety first, then being addressed,
// then a prediction error, then novelty, then routine. Pure: no clock, no database, no model.
import { isUrgentKind, type UrgentKind } from "./catalog";

export interface SalienceInput {
  urgentKind?: UrgentKind;
  addressed?: boolean;
  /** The observation contradicts a working belief or a confirmed fact (a prediction error). */
  contradicts?: boolean;
  novel?: boolean;
  predicted?: boolean;
}
export type SalienceClass = "urgent" | "addressed" | "surprise" | "novelty" | "routine";
export interface Salience {
  rank: 1 | 2 | 3 | 4 | 5;
  class: SalienceClass;
  /** Milliseconds from cue to first action. Only the urgent class has hard budgets; the rest follow their own turn budgets. */
  budgetMs: { attend?: number; speak?: number; notify?: number; look?: number };
}

export function rankSalience(input: SalienceInput): Salience {
  if (input.urgentKind !== undefined) {
    if (!isUrgentKind(input.urgentKind)) throw new Error(`salience: "${String(input.urgentKind)}" is not an urgent kind. Only the fixed list ranks first.`);
    return { rank: 1, class: "urgent", budgetMs: { attend: 1000, speak: 3000, notify: 5000 } };
  }
  if (input.addressed) return { rank: 2, class: "addressed", budgetMs: {} };
  if (input.contradicts) return { rank: 3, class: "surprise", budgetMs: { look: 2000 } };
  if (input.novel && !input.predicted) return { rank: 4, class: "novelty", budgetMs: {} };
  return { rank: 5, class: "routine", budgetMs: {} };
}
