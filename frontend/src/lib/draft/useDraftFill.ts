import { useCallback, useRef, useState } from "react";

export interface DraftChange<Fields> { next: Fields; previous: Fields }
export interface UseDraftFillOptions<Fields, Draft> {
  fields: Fields;
  setFields: (next: Fields) => void;
  request: (kind: "write" | "surprise") => Promise<Draft>;
  apply: (fields: Fields, draft: Draft) => DraftChange<Fields>;
  undoFields?: (current: Fields, applied: DraftChange<Fields>) => Fields;
  errorLine?: (error: unknown) => string;
}

export function useDraftFill<Fields, Draft>({ fields, setFields, request, apply, undoFields, errorLine }: UseDraftFillOptions<Fields, Draft>) {
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Draft | null>(null);
  const [change, setChange] = useState<DraftChange<Fields> | null>(null);
  const changeRef = useRef<DraftChange<Fields> | null>(null);

  const run = useCallback(async (kind: "write" | "surprise") => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const draft = await request(kind);
      const applied = apply(fieldsRef.current, draft);
      changeRef.current = applied;
      setChange(applied);
      fieldsRef.current = applied.next;
      setFields(applied.next);
      setPreview(draft);
    } catch (cause) {
      setError(errorLine ? errorLine(cause) : cause instanceof Error && cause.message ? cause.message : "Could not write this draft. Try again.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [apply, errorLine, request, setFields]);

  const undo = useCallback(() => {
    const applied = changeRef.current;
    if (!applied) return;
    const previous = undoFields ? undoFields(fieldsRef.current, applied) : applied.previous;
    setFields(previous);
    fieldsRef.current = previous;
    changeRef.current = null;
    setChange(null);
    setPreview(null);
  }, [setFields, undoFields]);
  const noteEdit = useCallback(() => {
    if (!changeRef.current) return;
    changeRef.current = null;
    setChange(null);
  }, []);
  const dismiss = useCallback(() => {
    setPreview(null);
    setError("");
    changeRef.current = null;
    setChange(null);
  }, []);

  return { busy, error, preview, undoAvailable: change !== null, write: () => run("write"), surprise: () => run("surprise"), undo, dismiss, noteEdit };
}
