// OPS-09: what the readiness check learned about structured output (a JSON schema
// answer) from the engine's current start. No imports, so llm.ts can read it without a cycle.
export interface StructuredProof {
  /** The engine start this was proved on (the Stack's check generation). */
  start: string;
  structured: boolean;
  reason: string | null;
}

let proof: StructuredProof | null = null;

export function structuredProof(): StructuredProof | null { return proof; }
export function setStructuredProof(value: StructuredProof): void { proof = value; }

/** False only when the engine was proved unable to answer a schema; unproven reads as allowed. Turns that need a
 * structured answer drop the schema when this is false and use their own existing parse-failure path. */
export function structuredAllowed(): boolean { return proof?.structured !== false; }

export function __resetStructuredProofForTests(): void { proof = null; }
