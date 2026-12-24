import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { InitialTarget } from "@/lib/tauri";

/** Stands in for the Rust backend. */
const backend = vi.hoisted(() => {
  // React 19's act() requires this flag.
  (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  return {
    target: { kind: "none" } as InitialTarget,
    files: {} as Record<string, string>,
    /** Every list sent by `setWatchedFiles`, in order. */
    watched: [] as string[][],
    /** The files opened (`readFile`) and re-read (`reloadFile`), in order. */
    opened: [] as string[],
    reloaded: [] as string[],
    fileChanged: (_paths: string[]) => {},
  };
});

vi.mock("@/lib/tauri", () => {
  const unlisten = async () => () => {};
  return {
    tauri: {
      getInitialTarget: async () => backend.target,
      readFile: async (path: string) => {
        backend.opened.push(path);
        return backend.files[path];
      },
      reloadFile: async (path: string) => {
        backend.reloaded.push(path);
        return backend.files[path];
      },
      setWatchedFiles: async (paths: string[]) => {
        backend.watched.push(paths);
      },
      listFoldersGrouped: async () => [],
      listPinnedFiles: async () => [],
      getExpandedDirs: async () => [],
      setExpandedDirs: async () => {},
      loadPreferences: async () => ({}),
      savePreferences: async () => {},
      saveTheme: async () => {},
      getSettingsLoadStatus: async () => ({ corrupt_settings_path: null }),
      getHighlights: async () => ({ version: 2, highlights: [] }),
    },
    onFileChanged: async (cb: (paths: string[]) => void) => {
      backend.fileChanged = cb;
      return () => {};
    },
    onFolderChanged: unlisten,
    onCliTarget: unlisten,
    onMenuAction: unlisten,
    onFolderWatchLimit: unlisten,
    onHighlightsFlushRequest: unlisten,
    toAssetUrl: () => null,
  };
});
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {}, openPath: async () => {} }));
vi.mock("@/lib/dragOut", () => ({ startFileDrag: () => {} }));

let root: Root | null = null;

async function start(path: string, source: string) {
  backend.target = { kind: "file", path };
  backend.files = { [path]: source };
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<App />);
  });
  await shows(source.split("\n")[0].replace(/^# /, ""));
}

async function shows(heading: string) {
  await act(async () => {
    // The heading's text follows its permalink mark.
    await vi.waitFor(() => expect(document.querySelector("h1")?.textContent).toContain(heading));
  });
}

const tabLabels = () => closeButtons().map((button) => button.previousElementSibling?.textContent);

const closeButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label="Close tab"]'));

beforeEach(() => {
  backend.watched = [];
  backend.opened = [];
  backend.reloaded = [];
  localStorage.clear();
});

afterEach(() => {
  act(() => root!.unmount());
  root = null;
});

describe("live reload of a file opened on its own", () => {
  const path = "/home/u/notes/plan.md";

  it("has it watched while a tab shows it, and shows what the watch reports", async () => {
    await start(path, "# Draft");
    expect(backend.watched.at(-1)).toEqual([path]);

    const sent = backend.watched.length;
    backend.files[path] = "# Final";
    await act(async () => backend.fileChanged([path]));
    await shows("Final");
    // The same files are open: nothing to send again.
    expect(backend.watched).toHaveLength(sent);

    // The welcome tab comes first, the file's tab second.
    await act(async () => closeButtons()[1].click());
    expect(backend.watched.at(-1)).toEqual([]);
  });

  // Opening a file moves it to the top of the recent files; a reload must not.
  it("reloads a background tab without opening its file again", async () => {
    const other = "/home/u/notes/other.md";
    await start(path, "# Draft\n\n[then](other.md)");
    backend.files[other] = "# Other";
    await act(async () => document.querySelector<HTMLAnchorElement>('a[href="other.md"]')!.click());
    await shows("Other");

    backend.files[path] = "# Final";
    await act(async () => backend.fileChanged([path]));

    expect(backend.reloaded).toEqual([path]);
    expect(backend.opened).toEqual([path, other]);
  });
});

describe("a document on Windows", () => {
  it("is labelled with its name, and its relative links open next to it", async () => {
    const path = "C:\\Users\\me\\notes\\plan.md";
    const next = "C:\\Users\\me\\next.md";
    await start(path, "# Plan\n\n[then](../next.md)");
    expect(tabLabels()).toEqual(["Welcome", "plan.md"]);

    backend.files[next] = "# Next";
    await act(async () => document.querySelector<HTMLAnchorElement>('a[href="../next.md"]')!.click());
    await shows("Next");
    expect(tabLabels()).toEqual(["Welcome", "plan.md", "next.md"]);
    expect(backend.watched.at(-1)).toEqual([next, path]);
  });
});
