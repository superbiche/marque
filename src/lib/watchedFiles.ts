import { useEffect } from "react";
import { tauri } from "@/lib/tauri";
import type { TabState } from "@/lib/workspace";

/**
 * Keep the backend's live-reload watch on exactly the files that are open in
 * tabs, inside a folder workspace or not.
 */
export function useWatchedFiles(tabs: Record<string, TabState>) {
  // A string, so that reloading a tab (same files) sends nothing.
  const key = JSON.stringify(Object.values(tabs).flatMap((tab) => tab.filePath ?? []).sort());
  useEffect(() => {
    tauri
      .setWatchedFiles(JSON.parse(key) as string[])
      .catch((error) => console.error("failed to watch the open files", error));
  }, [key]);
}
