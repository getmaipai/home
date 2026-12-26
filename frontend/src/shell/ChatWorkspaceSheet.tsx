import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@maipai/ui/src/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maipai/ui/src/ui/tabs";
import { ChatWorkspaceControls } from "./ChatWorkspaceControls";
import { orderWorkspaceTabs, useChatWorkspace } from "./chatWorkspacePane";

/** The coding workspace on a phone: one full-screen sheet over the thread (Changes, Files, Terminal, Plan, Preview), a labeled Close in the top row, safe-area padding at both edges, 44px touch targets. Close returns to the thread. */
export function ChatWorkspaceSheet({ open, onOpenChange, tab, onTabChange, onEscapeKeyDown }: { open: boolean; onOpenChange: (open: boolean) => void; tab: string; onTabChange: (id: string) => void; onEscapeKeyDown?: (event: KeyboardEvent) => void }) {
  const tabs = orderWorkspaceTabs(useChatWorkspace().tabs);
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side="right" showCloseButton={false} data-testid="workspace-tabs-drawer" onEscapeKeyDown={onEscapeKeyDown} className="h-dvh w-screen max-w-none gap-0 p-0 sm:max-w-none">
      <SheetTitle className="sr-only">{i18n._({ id: "Workspace tabs", message: "Workspace tabs" })}</SheetTitle>
      <SheetDescription className="sr-only">{i18n._({ id: "The files, changes and activity of the workspace attached to this chat.", message: "The files, changes and activity of the workspace attached to this chat." })}</SheetDescription>
      <div className="flex items-center gap-2 border-b border-border px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <div className="min-w-0 flex-1"><ChatWorkspaceControls part="pane-title" /></div>
        <ChatWorkspaceControls part="pane-actions" />
        <SheetClose asChild><Button type="button" variant="outline" className="min-h-11 px-4">{i18n._({ id: "Close", message: "Close" })}</Button></SheetClose>
      </div>
      <Tabs value={tab} onValueChange={onTabChange} className="min-h-0 flex-1 gap-0">
        <div className="overflow-x-auto overflow-y-hidden border-b border-border px-2"><TabsList variant="line">{tabs.map((item) => <TabsTrigger key={item.id} value={item.id} className="min-h-11 px-4">{item.label}</TabsTrigger>)}</TabsList></div>
        {tabs.map((item) => <TabsContent key={item.id} value={item.id} className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{item.content}</TabsContent>)}
      </Tabs>
    </SheetContent>
  </Sheet>;
}
