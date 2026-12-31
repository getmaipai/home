import { createContext, useContext, type ReactNode } from "react";

const AmbientHeaderContext = createContext<ReactNode>(null);

export const AmbientHeaderProvider = AmbientHeaderContext.Provider;
export function useAmbientHeader() { return useContext(AmbientHeaderContext); }

// PREP-44: one companion picture on screen. While the companion pane is open its large picture is the one, so the chat draws none.
const CompanionPaneOpenContext = createContext(false);

export const CompanionPaneOpenProvider = CompanionPaneOpenContext.Provider;
export function useCompanionPaneOpen() { return useContext(CompanionPaneOpenContext); }
