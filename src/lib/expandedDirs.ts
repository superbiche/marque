import { useCallback, useEffect, useRef, useState } from "react";
import { tauri } from "@/lib/tauri";

/**
 * The sidebar's expanded directories (absolute paths), kept in the settings
 * file so that they survive a restart. Every change is saved as it happens;
 * changes made while the stored list is still loading are added to it.
 */
export function useExpandedDirs() {
  const [expandedDirs, setExpandedDirs] = useState<ReadonlySet<string>>(new Set());
  const current = useRef(expandedDirs);
  // Saving before the stored list arrived would overwrite it.
  const loaded = useRef(false);

  const apply = useCallback((next: ReadonlySet<string>) => {
    current.current = next;
    setExpandedDirs(next);
    if (!loaded.current) return;
    tauri
      .setExpandedDirs([...next])
      .catch((error) => console.error("failed to save expanded directories", error));
  }, []);

  useEffect(() => {
    let cancelled = false;
    tauri
      .getExpandedDirs()
      .then((stored) => {
        if (cancelled) return;
        loaded.current = true;
        apply(new Set([...stored, ...current.current]));
      })
      .catch((error) => console.error("failed to load expanded directories", error));
    return () => {
      cancelled = true;
    };
  }, [apply]);

  const update = useCallback(
    (change: (previous: ReadonlySet<string>) => ReadonlySet<string>) => {
      const next = change(current.current);
      if (next !== current.current) apply(next);
    },
    [apply],
  );

  return [expandedDirs, update] as const;
}
