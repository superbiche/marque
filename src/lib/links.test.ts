import { describe, expect, it } from "vitest";
import { classifyLink } from "./links";

describe("classifyLink", () => {
  it("classifies decoded in-document anchors", () => {
    expect(classifyLink("#My%20Heading", "/docs/readme.md")).toEqual({
      kind: "anchor",
      slug: "My Heading",
    });
  });

  it.each([
    "https://example.com/docs",
    "http://example.com",
    "mailto:hello@example.com",
    "obsidian://open?vault=notes",
  ])(
    "classifies %s as external",
    (href) => {
      expect(classifyLink(href, "/docs/readme.md")).toEqual({ kind: "external", url: href });
    },
  );

  it("resolves relative markdown paths and fragments from the current document", () => {
    expect(classifyLink("./guide.md#Part%202", "/docs/reference/readme.md")).toEqual({
      kind: "markdown",
      path: "/docs/reference/guide.md",
      fragment: "Part 2",
    });
    expect(classifyLink("../../overview.MDX", "/docs/reference/api/readme.md")).toEqual({
      kind: "markdown",
      path: "/docs/overview.MDX",
    });
  });

  it("preserves absolute paths and recognizes every supported markdown extension", () => {
    expect(classifyLink("/shared/Guide.mdown#Install", "/docs/readme.md")).toEqual({
      kind: "markdown",
      path: "/shared/Guide.mdown",
      fragment: "Install",
    });
    expect(classifyLink("/shared/component.MKD", "/docs/readme.md")).toEqual({
      kind: "markdown",
      path: "/shared/component.MKD",
    });
    expect(classifyLink("/shared/notes.markdown")).toEqual({
      kind: "markdown",
      path: "/shared/notes.markdown",
    });
  });

  it("decodes filesystem paths and leaves non-markdown files for the system handler", () => {
    expect(classifyLink("../my%20notes.md", "/docs/current/readme.md")).toEqual({
      kind: "markdown",
      path: "/docs/my notes.md",
    });
    expect(classifyLink("./diagram.svg#layer-1", "/docs/readme.md")).toEqual({
      kind: "path",
      path: "/docs/diagram.svg",
    });
  });

  it("resolves links from a document on Windows", () => {
    const doc = "C:\\repo\\docs\\plan.md";
    expect(classifyLink("../README.md#Usage", doc)).toEqual({
      kind: "markdown",
      path: "C:\\repo\\README.md",
      fragment: "Usage",
    });
    expect(classifyLink("notes%5Ca%20b.md", doc)).toEqual({
      kind: "markdown",
      path: "C:\\repo\\docs\\notes\\a b.md",
    });
    expect(classifyLink("%5C%5Cattacker%5Cshare%5Ca.md", doc)).toEqual({ kind: "unresolved" });
  });

  it("reads a letter before a colon as a drive, never as a URL scheme", () => {
    const doc = "C:\\repo\\docs\\plan.md";
    expect(classifyLink("D%3A/notes/a.md", doc)).toEqual({
      kind: "markdown",
      path: "D:\\notes\\a.md",
    });
    // `C:foo` is relative to a working directory that a document does not have.
    expect(classifyLink("C%3Afoo", doc)).toEqual({ kind: "unresolved" });
    expect(classifyLink("C:foo", doc)).toEqual({ kind: "unresolved" });
    expect(classifyLink("C:foo", "/docs/readme.md")).toEqual({ kind: "unresolved" });
    expect(classifyLink("C:foo")).toEqual({ kind: "unresolved" });
  });

  it("does not guess a relative path without a current document", () => {
    expect(classifyLink("./guide.md")).toEqual({ kind: "unresolved" });
    expect(classifyLink("../diagram.svg#part")).toEqual({ kind: "unresolved" });
  });
});
