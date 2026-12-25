import { describe, expect, it } from "vitest";
import { basename, dirname, isWithin, normalizePosixPath, resolveReference } from "./paths";

describe("basename and dirname", () => {
  it("split Windows paths on backslashes", () => {
    expect(basename("C:\\Users\\me\\plan.md")).toBe("plan.md");
    expect(basename("\\\\?\\C:\\Users\\me\\plan.md")).toBe("plan.md");
    expect(basename("\\\\server\\share\\plan.md")).toBe("plan.md");
    expect(dirname("C:\\Users\\me\\plan.md")).toBe("C:\\Users\\me");
  });

  it("keep a backslash that is part of a POSIX file name", () => {
    expect(basename("/home/u/a\\b.md")).toBe("a\\b.md");
    expect(dirname("/home/u/a\\b.md")).toBe("/home/u");
  });
});

describe("isWithin", () => {
  it("follows the separator of the directory", () => {
    expect(isWithin("C:\\docs\\plans", "C:\\docs")).toBe(true);
    expect(isWithin("C:\\docs\\plans", "C:\\")).toBe(true);
    expect(isWithin("C:\\docs", "C:\\docs")).toBe(true);
    expect(isWithin("C:\\docs-old", "C:\\docs")).toBe(false);
    expect(isWithin("/home/u/docs/plans", "/home/u/docs")).toBe(true);
    expect(isWithin("/home/u/docs-old", "/home/u/docs")).toBe(false);
  });

  it("ignores the case of Windows paths only", () => {
    expect(isWithin("C:\\Docs\\plans", "c:\\docs")).toBe(true);
    expect(isWithin("\\\\Server\\Share\\docs", "\\\\server\\share")).toBe(true);
    expect(isWithin("c:\\DOCS", "C:\\docs")).toBe(true);
    expect(isWithin("/home/u/Docs/plans", "/home/u/docs")).toBe(false);
  });
});

describe("normalizePosixPath", () => {
  it("normalizes dot segments without using Node path APIs", () => {
    expect(normalizePosixPath("/docs/./guides/../intro.md")).toBe("/docs/intro.md");
    expect(normalizePosixPath("notes/../../guide.md")).toBe("../guide.md");
    expect(normalizePosixPath("/")).toBe("/");
  });
});

describe("resolveReference in a document on Windows", () => {
  const doc = "C:\\repo\\docs\\plan.md";

  it("spells the result with backslashes", () => {
    expect(resolveReference("img/a.png", doc)).toBe("C:\\repo\\docs\\img\\a.png");
    expect(resolveReference("..\\README.md", doc)).toBe("C:\\repo\\README.md");
    expect(resolveReference("/assets/a.png", doc)).toBe("C:\\assets\\a.png");
    expect(resolveReference("D:/notes/a.md", doc)).toBe("D:\\notes\\a.md");
    expect(resolveReference("/D:/notes/a.md", doc)).toBe("D:\\notes\\a.md");
  });

  it("never climbs above the drive or the share", () => {
    expect(resolveReference("../../../../a.md", doc)).toBe("C:\\a.md");
    expect(resolveReference("../../a.md", "\\\\server\\share\\docs\\plan.md")).toBe(
      "\\\\server\\share\\a.md",
    );
  });

  it("keeps the canonical form of the document", () => {
    expect(resolveReference("../a.md", "\\\\?\\C:\\repo\\docs\\plan.md")).toBe(
      "\\\\?\\C:\\repo\\a.md",
    );
    expect(resolveReference("../../a.md", "\\\\?\\UNC\\server\\share\\docs\\plan.md")).toBe(
      "\\\\?\\UNC\\server\\share\\a.md",
    );
  });

  it("refuses references to a server and drive-relative ones", () => {
    expect(resolveReference("\\\\attacker\\share\\a.png", doc)).toBeNull();
    expect(resolveReference("//attacker/share/a.png", doc)).toBeNull();
    expect(resolveReference("/\\attacker\\share\\a.png", doc)).toBeNull();
    expect(resolveReference("C:a.md", doc)).toBeNull();
  });
});
