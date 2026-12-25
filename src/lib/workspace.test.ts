import { describe, expect, it } from "vitest";
import { createInitialState, reduce, getActivePane, getActiveTab } from "./workspace";

const open = (
  state: ReturnType<typeof createInitialState>,
  path: string,
  source = "x",
  realPath = path,
) => reduce(state, { type: "OPEN_FILE", path, realPath, title: path, source });

describe("workspace reducer", () => {
  it("starts with one welcome tab in one pane", () => {
    const s = createInitialState("welcome");
    expect(s.panes).toHaveLength(1);
    expect(Object.keys(s.tabs)).toHaveLength(1);
    expect(getActiveTab(s)?.title).toBe("Welcome");
  });

  it("OPEN_FILE adds a new tab and activates it", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    expect(getActivePane(s).tabIds).toHaveLength(2);
    expect(getActiveTab(s)?.filePath).toBe("/a.md");
  });

  it("OPEN_FILE on an already-open path switches to existing tab instead of duplicating", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = open(s, "/b.md");
    s = open(s, "/a.md"); // same path again
    expect(getActivePane(s).tabIds).toHaveLength(3);
    expect(getActiveTab(s)?.filePath).toBe("/a.md");
  });

  it("OPEN_FILE gives a file one tab, whatever path leads to it", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = open(s, "/b.md");
    s = open(s, "/latest.md", "x", "/a.md");
    expect(getActivePane(s).tabIds).toHaveLength(3);
    expect(getActiveTab(s)?.filePath).toBe("/a.md");
    expect(getActiveTab(s)?.title).toBe("/a.md");
  });

  it("OPEN_FILE of a path that now leads elsewhere refreshes its tab", () => {
    let s = createInitialState("w");
    s = open(s, "/latest.md", "one", "/v1.md");
    s = open(s, "/latest.md", "two", "/v2.md");
    expect(getActivePane(s).tabIds).toHaveLength(2);
    expect(getActiveTab(s)).toMatchObject({ source: "two", realPath: "/v2.md" });
    // The file it used to lead to is no longer shown anywhere.
    s = open(s, "/v1.md", "one");
    expect(getActivePane(s).tabIds).toHaveLength(3);
  });

  it("UPDATE_TAB_SOURCE records that a path leads elsewhere, the text being the same", () => {
    let s = createInitialState("w");
    s = open(s, "/latest.md", "same", "/v1.md");
    const tabId = getActiveTab(s)!.id;
    s = reduce(s, { type: "UPDATE_TAB_SOURCE", tabId, source: "same", realPath: "/v2.md" });
    expect(s.tabs[tabId].realPath).toBe("/v2.md");
    s = open(s, "/v2.md", "same");
    expect(getActivePane(s).tabIds).toHaveLength(2);
  });

  it("OPEN_FILE prefers the tab of that very path to another showing the file", () => {
    let s = createInitialState("w");
    s = open(s, "/latest.md", "one", "/v1.md");
    s = open(s, "/v2.md", "two");
    const [latest, v2] = getActivePane(s).tabIds.slice(1);
    s = reduce(s, {
      type: "UPDATE_TAB_SOURCE",
      tabId: latest,
      source: "two",
      realPath: "/v2.md",
    });
    s = open(s, "/v2.md", "two");
    expect(getActivePane(s).activeTabId).toBe(v2);
  });

  it("CLOSE_TAB removes the tab and picks a sibling as active", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = open(s, "/b.md"); // active is b
    const pane = getActivePane(s);
    const aTabId = pane.tabIds[1]; // a is index 1
    s = reduce(s, { type: "CLOSE_TAB", tabId: aTabId, paneId: pane.id });
    expect(getActivePane(s).tabIds).toHaveLength(2);
    expect(getActiveTab(s)?.filePath).toBe("/b.md");
  });

  it("SPLIT creates an empty new pane and switches focus to it", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = reduce(s, { type: "SPLIT", direction: "vertical" });
    expect(s.panes).toHaveLength(2);
    expect(s.split).toBe("vertical");
    const newPane = s.panes[1];
    expect(s.activePaneId).toBe(newPane.id);
    expect(newPane.tabIds).toEqual([]);
    expect(newPane.activeTabId).toBeNull();
  });

  it("OPEN_FILE goes into the active (new) pane after split", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = reduce(s, { type: "SPLIT", direction: "vertical" });
    s = open(s, "/c.md");
    const right = s.panes[1];
    expect(right.tabIds.map((id) => s.tabs[id].filePath)).toContain("/c.md");
  });

  it("CLOSE_SPLIT collapses to the focused pane", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = reduce(s, { type: "SPLIT", direction: "horizontal" });
    s = open(s, "/c.md");
    s = reduce(s, { type: "CLOSE_SPLIT" });
    expect(s.panes).toHaveLength(1);
    expect(s.split).toBeNull();
    expect(getActiveTab(s)?.filePath).toBe("/c.md");
  });

  it("closing the last tab in the second pane collapses split automatically", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = reduce(s, { type: "SPLIT", direction: "vertical" });
    s = open(s, "/c.md"); // populates the empty new pane
    const newPane = s.panes[1];
    const onlyTab = newPane.activeTabId!;
    s = reduce(s, { type: "CLOSE_TAB", tabId: onlyTab, paneId: newPane.id });
    expect(s.panes).toHaveLength(1);
    expect(s.split).toBeNull();
  });

  it("UPDATE_TAB_SOURCE mutates only the targeted tab", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md", "old");
    const tabId = getActiveTab(s)!.id;
    s = reduce(s, { type: "UPDATE_TAB_SOURCE", tabId, source: "new", realPath: "/a.md" });
    expect(s.tabs[tabId].source).toBe("new");
  });

  it("UPDATE_TAB_SOURCE with the same text changes nothing", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md", "old");
    const tabId = getActiveTab(s)!.id;
    expect(
      reduce(s, { type: "UPDATE_TAB_SOURCE", tabId, source: "old", realPath: "/a.md" }),
    ).toBe(s);
  });

  it("FOCUS_PANE switches active pane only when the id exists", () => {
    let s = createInitialState("w");
    s = open(s, "/a.md");
    s = reduce(s, { type: "SPLIT", direction: "vertical" });
    const left = s.panes[0].id;
    s = reduce(s, { type: "FOCUS_PANE", paneId: left });
    expect(s.activePaneId).toBe(left);

    const before = s.activePaneId;
    s = reduce(s, { type: "FOCUS_PANE", paneId: "nonexistent" });
    expect(s.activePaneId).toBe(before);
  });
});
