import type { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";

export function narrate(result: RecognitionResult, place: string | null): { line: string; confidence: number } {
  const where = place?.replace(/[_-]/g, " ").toLowerCase().trim();
  const at = where ? `at the ${where}` : "here";
  const inside = where ? `in the ${where}` : "here";
  const carrierName = (id: string) => ({ amazon: "An Amazon", ups: "A UPS", fedex: "A FedEx", usps: "A USPS", dhl: "A DHL" } as Record<string, string>)[id]
    ?? `${/^[aeiou]/i.test(id) ? "An" : "A"} ${id.split(/[_-]/).map(w => w ? w[0]!.toUpperCase() + w.slice(1) : "").join(" ")}`;
  const people = result.people;
  const carrierPerson = people.find(p => p.uniform) ?? (result.carriers.find(c => c.on === "uniform") ? people[0] : undefined);
  const carrier = carrierPerson?.uniform ?? result.carriers.find(c => c.on === "uniform")?.brand;
  const carried = result.packages.find(p => p.state === "carried");
  if (carrier && carrierPerson && carried) return { line: `${carrierName(carrier)} driver is ${at} with a package.`, confidence: Math.min(carrierPerson.score, carried.score) };
  if (carrier && carrierPerson) return { line: `${carrierName(carrier)} driver is ${at}.`, confidence: carrierPerson.score };
  const known = people.filter(p => p.known).slice(0, 2);
  if (known.length > 1) return { line: `${known[0]!.known!.name} and ${known[1]!.known!.name} are ${at}.`, confidence: Math.min(known[0]!.score, known[1]!.score) };
  if (known.length) return { line: `${known[0]!.known!.name} is ${at}.`, confidence: known[0]!.score };
  if (people.length && carried) return { line: `Someone is ${at} with a package.`, confidence: Math.min(people[0]!.score, carried.score) };
  if (people.length) return { line: `Someone is ${at}.`, confidence: people[0]!.score };
  const vehicle = result.vehicles[0];
  if (vehicle?.plate?.known) return { line: `${vehicle.plate.known} is ${inside}.`, confidence: vehicle.plate.score };
  if (vehicle?.carrier) return { line: `${carrierName(vehicle.carrier)} ${vehicle.type === "other" ? "vehicle" : vehicle.type} is ${inside}.`, confidence: vehicle.score };
  if (vehicle) return { line: `A ${vehicle.type === "other" ? "vehicle" : vehicle.type} is ${inside}.`, confidence: vehicle.score };
  const left = result.packages.find(p => p.state === "left");
  if (left) return { line: `A package was left ${at}.`, confidence: left.score };
  return { line: "", confidence: 0 };
}
