export function pushAllowed(input: {
  optedIn: boolean;
  devices: number;
  child: boolean;
  guardianAllowed: boolean;
}): boolean {
  if (!input.optedIn) return false;
  if (input.devices < 1) return false;
  if (input.child && !input.guardianAllowed) return false;
  return true;
}