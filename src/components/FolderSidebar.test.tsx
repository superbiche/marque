import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderSidebar } from "./FolderSidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PreferencesProvider } from "@/lib/preferences";
import type { AnnotatedFolder, TreeNode } from "@/lib/tauri";

/** What the backend keeps on disk: it outlives the sidebar, as across a restart. */
const settings = vi.hoisted(() => {
  // React 19's act() requires this flag.
  (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  return {
    expandedDirs: [] as string[],
    /** Holds back the answer to `getExpandedDirs` while set. */
    delay: null as Promise<void> | null,
    /** Answers `readFolderTree` instead of the POSIX tree while set. */
    tree: null as TreeNode | null,
  };
});

const file = (path: string): TreeNode => ({
  name: path.split("/").pop()!,
  path,
  is_dir: false,
  modified: 0,
  children: [],
});

const dir = (path: string, children: TreeNode[]): TreeNode => ({
  ...file(path),
  is_dir: true,
  children,
});

vi.mock("@/lib/tauri", () => ({
  tauri: {
    getExpandedDirs: async () => {
      const stored = [...settings.expandedDirs];
      await settings.delay;
      return stored;
    },
    setExpandedDirs: async (dirs: string[]) => {
      settings.expandedDirs = [...dirs];
    },
    readFolderTree: async () =>
      settings.tree ??
      dir("/root", [
        dir("/root/docs", [dir("/root/docs/guides", [file("/root/docs/guides/deep.md")])]),
        dir("/root/notes", [file("/root/notes/today.md")]),
      ]),
    loadPreferences: async () => ({}),
    savePreferences: async () => {},
  },
  onFolderChanged: async () => () => {},
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("@/lib/dragOut", () => ({ startFileDrag: () => {} }));

const FOLDERS: AnnotatedFolder[] = [
  { id: "f1", name: "root", path: "/root", added_at: "0", repo_root: null, repo_name: null },
];

let root: Root | null = null;

async function start(folders = FOLDERS, pinnedFiles: string[] = []) {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <PreferencesProvider>
        <TooltipProvider>
          <FolderSidebar
            folders={folders}
            onOpenFile={() => {}}
            onOpenPalette={() => {}}
            pinnedFiles={pinnedFiles}
            pinnedPaths={new Set()}
            onPinFile={() => {}}
            onUnpinFile={() => {}}
            onRevealFile={() => {}}
            onCopyPath={() => {}}
          />
        </TooltipProvider>
      </PreferencesProvider>,
    );
  });
}

function quit() {
  act(() => root!.unmount());
  root = null;
}

/** The sidebar row showing `name`, if it is visible. */
function row(name: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name);
}

async function click(element: Element) {
  await act(async () => {
    (element as HTMLElement).click();
  });
}

beforeEach(() => {
  settings.expandedDirs = [];
  settings.delay = null;
  settings.tree = null;
  localStorage.clear();
});

afterEach(() => {
  if (root) quit();
});

describe("FolderSidebar expansion state", () => {
  it("restores the expanded directories after a reload", async () => {
    await start();
    expect(row("guides")).toBeUndefined();
    await click(row("docs")!);
    await click(row("guides")!);
    expect(row("deep.md")).toBeDefined();
    quit();

    await start();
    expect(row("deep.md")).toBeDefined();
    expect(row("today.md")).toBeUndefined();
  });

  it("remembers that a directory was closed again", async () => {
    settings.expandedDirs = ["/root/docs", "/root/notes"];
    await start();
    await click(row("docs")!);
    quit();

    await start();
    expect(row("guides")).toBeUndefined();
    expect(row("today.md")).toBeDefined();
  });

  it("remembers collapse all", async () => {
    settings.expandedDirs = ["/root/docs", "/root/notes"];
    await start();
    // The first button after the folder's name is "Collapse all".
    await click(row("root")!.nextElementSibling!);
    expect(settings.expandedDirs).toEqual([]);
  });

  it("keeps the stored directories when one is toggled before they load", async () => {
    settings.expandedDirs = ["/root/docs"];
    let answer!: () => void;
    settings.delay = new Promise((resolve) => {
      answer = resolve;
    });
    await start();
    await click(row("notes")!);
    expect(settings.expandedDirs).toEqual(["/root/docs"]);

    await act(async () => answer());
    expect(row("guides")).toBeDefined();
    expect(row("today.md")).toBeDefined();
    expect([...settings.expandedDirs].sort()).toEqual(["/root/docs", "/root/notes"]);
  });
});

/** Paths as the backend spells them on Windows. */
describe("FolderSidebar with Windows paths", () => {
  const folder = { ...FOLDERS[0], path: "C:\\root" };
  const node = (name: string, path: string, children?: TreeNode[]): TreeNode => ({
    name,
    path,
    is_dir: children !== undefined,
    modified: 0,
    children: children ?? [],
  });

  it("collapses every directory below the folder with collapse all", async () => {
    settings.tree = node("root", "C:\\root", [
      node("docs", "C:\\root\\docs", [
        node("guides", "C:\\root\\docs\\guides", [
          node("deep.md", "C:\\root\\docs\\guides\\deep.md"),
        ]),
      ]),
    ]);
    settings.expandedDirs = ["C:\\root\\docs", "C:\\root\\docs\\guides", "C:\\root-old\\docs"];
    await start([folder]);
    expect(row("deep.md")).toBeDefined();

    await click(row("root")!.nextElementSibling!);
    expect(row("guides")).toBeUndefined();
    expect(settings.expandedDirs).toEqual(["C:\\root-old\\docs"]);
  });

  it("labels a pinned file with its name", async () => {
    await start([], ["C:\\Users\\me\\plan.md"]);
    expect(row("plan.md")?.title).toBe("C:\\Users\\me\\plan.md");
  });
});
