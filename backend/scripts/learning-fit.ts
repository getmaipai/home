// Prints the fitting report for the synthetic household fixtures: `bun run scripts/learning-fit.ts` from backend/.
import { fitHouseholds, loadHouseholdFixtures } from "../src/lib/learning/fitting";
console.log(fitHouseholds(loadHouseholdFixtures()).markdown);
