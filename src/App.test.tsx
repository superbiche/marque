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
    /** Where a path leads, for the links and mapped drives among `files`. */
    real: {} as Record<string, string>,
    cliTarget: (_target: InitialTarget) => {},
    drop: (_paths: string[]) => {},
    /** Every list sent by `setWatchedFiles`, in order. */
    watched: [] as string[][],
    /** The files opened (`readFile`) and re-read (`reloadFile`), in order. */
    opened: [] as string[],
    reloaded: [] as string[],
    fileChanged: (_paths: string[]) => {},
    fileRemoved: (_paths: string[]) => {},
  };
});

vi.mock("@/lib/tauri", () => {
  const unlisten = async () => () => {};
  return {
    tauri: {
      getInitialTarget: async () => backend.target,
      readFile: async (path: string) => {
        backend.opened.push(path);
        const realPath = backend.real[path] ?? path;
        return { source: backend.files[realPath], realPath };
      },
      reloadFile: async (path: string) => {
        backend.reloaded.push(path);
        const realPath = backend.real[path] ?? path;
        return { source: backend.files[realPath], realPath };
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
    onFileRemoved: async (cb: (paths: string[]) => void) => {
      backend.fileRemoved = cb;
      return () => {};
    },
    onFolderChanged: unlisten,
    onCliTarget: async (cb: (target: InitialTarget) => void) => {
      backend.cliTarget = cb;
      return () => {};
    },
    onMenuAction: unlisten,
    onFolderWatchLimit: unlisten,
    onHighlightsFlushRequest: unlisten,
    toAssetUrl: () => null,
  };
});
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (cb: (e: unknown) => void) => {
      backend.drop = (paths) => cb({ payload: { type: "drop", paths } });
      return () => {};
    },
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {}, openPath: async () => {} }));
vi.mock("@/lib/dragOut", () => ({ startFileDrag: () => {} }));

let root: Root | null = null;

async function start(path: string, source: string, name = path.split(/[\\/]/).pop()!) {
  backend.target = { kind: "file", path, name };
  backend.files = { [path]: source };
  backend.real = {};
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

  it("says so when an open file is deleted, and keeps what it shows", async () => {
    await start(path, "# Draft");

    await act(async () => backend.fileRemoved([path]));

    expect(document.body.textContent).toContain("plan.md was deleted or moved.");
    await shows("Draft");
    expect(tabLabels()).toEqual(["Welcome", "plan.md"]);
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

describe("a file reached by more than one path", () => {
  const file = "/home/u/plans/plan-v3.md";
  const link = "/home/u/latest.md";

  it("has one tab, named as the command called it", async () => {
    await start(file, "# Plan", "latest.md");
    expect(tabLabels()).toEqual(["Welcome", "latest.md"]);

    backend.real[link] = file;
    await act(async () => backend.drop([link]));
    await act(async () => backend.cliTarget({ kind: "file", path: file, name: "plan-v3.md" }));

    expect(tabLabels()).toEqual(["Welcome", "latest.md"]);
  });

  it("is named as the command called it when the command opens it", async () => {
    await start("/home/u/index.md", "# Index");
    backend.files[file] = "# Plan";

    await act(async () => backend.cliTarget({ kind: "file", path: file, name: "latest.md" }));
    await shows("Plan");

    expect(tabLabels()).toEqual(["Welcome", "index.md", "latest.md"]);
  });

  it("has one tab when a mapped drive and its share both name it", async () => {
    const share = "\\\\server\\plans\\plan.md";
    await start("C:\\notes\\a.md", "# A");
    backend.files[share] = "# Plan";
    backend.real["Z:\\plan.md"] = share;

    await act(async () => backend.drop(["Z:\\plan.md"]));
    await shows("Plan");
    await act(async () => backend.drop([share]));

    expect(tabLabels()).toEqual(["Welcome", "a.md", "plan.md"]);
    expect(backend.watched.at(-1)).toEqual(["C:\\notes\\a.md", "Z:\\plan.md"]);
  });

  it("scrolls to the heading a link names when it is open under another path", async () => {
    const scrollTo = vi.spyOn(HTMLElement.prototype, "scrollTo");
    await start("/home/u/index.md", `# Index\n\n[steps](${file}#steps)`);
    backend.files[file] = "# Plan\n\n## Steps";
    backend.real[link] = file;
    await act(async () => backend.drop([link]));
    await shows("Plan");
    // A click on the index tab's label brings the index back.
    await act(async () => (closeButtons()[1].previousElementSibling as HTMLElement).click());
    await shows("Index");
    scrollTo.mockClear();

    await act(async () =>
      document.querySelector<HTMLAnchorElement>(`a[href="${file}#steps"]`)!.click(),
    );
    await act(async () => {
      await vi.waitFor(() => expect(scrollTo).toHaveBeenCalled());
    });

    expect(tabLabels()).toEqual(["Welcome", "index.md", "latest.md"]);
    scrollTo.mockRestore();
  });

  it("follows a link that is pointed at another file", async () => {
    await start(link, "# One");
    backend.real[link] = file;
    backend.files[file] = "# Two";
    await act(async () => backend.fileChanged([link]));
    await shows("Two");

    // The tab is now that file's: opening it by name gives no second one.
    await act(async () => backend.drop([file]));
    expect(tabLabels()).toEqual(["Welcome", "latest.md"]);
  });
});

describe("a link that leads nowhere", () => {
  it.each([
    ["a drive-relative name", "C:\\repo\\plan.md", "C%3Aname"],
    ["a server share", "C:\\repo\\plan.md", "//server/share/a.md"],
    ["a drive outside Windows", "/home/u/plan.md", "D%3A/notes/a.md"],
  ])("does nothing for %s, in the webview too", async (_what, path, href) => {
    await start(path, `# Plan\n\n[nowhere](${href})`);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });

    await act(async () => {
      document.querySelector(`a[href="${href}"]`)!.dispatchEvent(click);
    });

    expect(click.defaultPrevented).toBe(true);
    expect(tabLabels()).toEqual(["Welcome", "plan.md"]);
    expect(backend.opened).toEqual([path]);
  });
});
