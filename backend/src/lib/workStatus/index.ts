// PREP-29 (docs/design/work-status-records-2026-12-30.md): one read, many suppliers. A new kind of work adds a supplier
// here and nothing else; a reader never branches on the kind.
import type { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import type { WorkStatusStep } from "@maipai/spec/gen/ts/work-status-step.js";
import { codingStatus } from "@/lib/workStatus/coding";
import { codingSteps } from "@/lib/workStatus/codingSteps";
import { chatStatus } from "@/lib/workStatus/chat";
import { jobStatus } from "@/lib/workStatus/job";
import { projectStatus } from "@/lib/workStatus/project";
import type { TaskRead } from "@/lib/workStatus/page";
import { isGuestRole } from "@/lib/audience";
import type { PersonRow } from "@/types";

export interface WorkStatusSupplier {
  /** Null when the viewer may not see it or it does not exist: the two read the same. */
  status(person: PersonRow, id: string, read?: TaskRead): WorkStatus | null;
  /** The steps under one task, where the kind of work has them. */
  steps?(person: PersonRow, id: string, task: string): WorkStatusStep[] | null;
}

const SUPPLIERS: Record<string, WorkStatusSupplier> = {
  chat: { status: chatStatus },
  job: { status: jobStatus },
  project: { status: projectStatus },
  coding: { status: codingStatus, steps: codingSteps },
};

export function workStatus(person: PersonRow, ref: { kind: string; id: string }, read?: TaskRead): WorkStatus | null {
  if (isGuestRole(person.role)) return null;
  return Object.hasOwn(SUPPLIERS, ref.kind) ? SUPPLIERS[ref.kind]!.status(person, ref.id, read) : null;
}

export function workSteps(person: PersonRow, ref: { kind: string; id: string }, task: string): WorkStatusStep[] | null {
  if (isGuestRole(person.role)) return null;
  return Object.hasOwn(SUPPLIERS, ref.kind) ? (SUPPLIERS[ref.kind]!.steps?.(person, ref.id, task) ?? null) : null;
}
