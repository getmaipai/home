export function offerDue(input: { streak: number; declinedRecently: boolean; restricted: boolean }): boolean {
  return input.streak >= 20 && !input.declinedRecently && !input.restricted;
}
