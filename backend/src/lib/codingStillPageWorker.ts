// Cleans one page off the main thread: a page can be written to take a parser half a minute, and the hub must not stop for it. The caller ends this worker
// when its time is up. It must not import @/db (see snapshotWorker.ts).
import { parentPort } from "node:worker_threads";
import { stillHtml } from "@/lib/codingStillPage";

parentPort?.on("message", (page: string) => {
  try { parentPort!.postMessage({ page: stillHtml(page) }); } catch { parentPort!.postMessage({ page: null }); }
});
