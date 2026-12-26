// PH1: the phone header's muted second line, "worker · project · state", for a coding chat. A part nothing knows is left out, never invented.
export function phoneSubline({ worker, project, state }: { worker?: string | undefined; project?: string | undefined; state?: string | undefined }): string | undefined {
  const line = [worker, project, state].filter((part): part is string => Boolean(part && part.trim())).join(" · ");
  return line || undefined;
}
