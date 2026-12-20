import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

export type CoordinatedSheet = "companion" | "artifact" | null;
const SheetContext = createContext<{ open: CoordinatedSheet; show: (sheet: Exclude<CoordinatedSheet, null>) => void; close: (sheet: Exclude<CoordinatedSheet, null>) => void } | null>(null);

export function SheetCoordinator({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<CoordinatedSheet>(null);
  const show = useCallback((sheet: Exclude<CoordinatedSheet, null>) => setOpen(sheet), []);
  const close = useCallback((sheet: Exclude<CoordinatedSheet, null>) => setOpen((current) => current === sheet ? null : current), []);
  const value = useMemo(() => ({ open, show, close }), [open, show, close]);
  return <SheetContext.Provider value={value}>{children}</SheetContext.Provider>;
}

export function useSheetCoordinator() {
  const value = useContext(SheetContext);
  return value ?? fallbackCoordinator;
}

let fallbackOpen: CoordinatedSheet = null;
const fallbackCoordinator = {
  get open() { return fallbackOpen; },
  show(sheet: Exclude<CoordinatedSheet, null>) { fallbackOpen = sheet; },
  close(sheet: Exclude<CoordinatedSheet, null>) { if (fallbackOpen === sheet) fallbackOpen = null; },
};
