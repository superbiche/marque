import { afterEach, describe, expect, it } from "vitest";
import { handleCopyAsMarkdown } from "./copyAsMarkdown";
import { renderMarkdown } from "./markdown";

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

/** Render `source` as the viewer does, inside an article. */
function mount(source: string): HTMLElement {
  const article = document.createElement("article");
  article.innerHTML = renderMarkdown(source);
  document.body.replaceChildren(article);
  return article;
}

/** The text node holding `needle`, and where it starts in it. */
function locate(container: HTMLElement, needle: string): [Text, number] {
  const walk = (node: Node): [Text, number] | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      const index = (node as Text).data.indexOf(needle);
      return index === -1 ? null : [node as Text, index];
    }
    for (const child of Array.from(node.childNodes)) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  const found = walk(container);
  if (!found) throw new Error(`no text node holds ${JSON.stringify(needle)}`);
  return found;
}

function select(start: [Node, number], end: [Node, number]): void {
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Select from the first character of `from` through the last one of `to`. */
function selectText(container: HTMLElement, from: string, to: string): void {
  const [startNode, startIndex] = locate(container, from);
  const [endNode, endIndex] = locate(container, to);
  select([startNode, startIndex], [endNode, endIndex + to.length]);
}

/** Run the copy handler; `null` means the copy was left to the browser. */
function copy(container: HTMLElement, source: string): string | null {
  let written: string | null = null;
  let prevented = false;
  const handled = handleCopyAsMarkdown(
    {
      preventDefault: () => {
        prevented = true;
      },
      clipboardData: {
        setData: (_type: string, value: string) => {
          written = value;
        },
      },
    } as unknown as ClipboardEvent,
    container,
    source,
  );
  expect(prevented).toBe(handled);
  expect(written !== null).toBe(handled);
  return written;
}

const TWO_PARAGRAPHS = "First **bold** paragraph.\n\nSecond _last_ paragraph.";

describe("handleCopyAsMarkdown, one block", () => {
  it("copies the markdown of a block selected in full", () => {
    const article = mount("A **whole** block");
    selectText(article, "A ", " block");
    expect(copy(article, "A **whole** block")).toBe("A **whole** block");
  });

  it("leaves a partial selection to the browser", () => {
    const article = mount("A whole block");
    selectText(article, "whole", "whole");
    expect(copy(article, "A whole block")).toBeNull();
  });

  it("does not require the heading permalink to be selected", () => {
    const article = mount("## The plan");
    selectText(article, "The plan", "The plan");
    expect(copy(article, "## The plan")).toBe("## The plan");
  });

  it("does not require the code block's Copy button to be selected", () => {
    const source = "```\nmake build\n```";
    const article = mount(source);
    const button = document.createElement("button");
    button.className = "copy-code-btn";
    button.textContent = "Copy";
    article.querySelector("pre")!.appendChild(button);
    selectText(article, "make build", "make build");
    expect(copy(article, source)).toBe(source);
  });
});

describe("handleCopyAsMarkdown, several blocks", () => {
  it("copies the markdown when both end blocks are selected in full", () => {
    const article = mount(TWO_PARAGRAPHS);
    selectText(article, "First", " paragraph.");
    const [end, index] = locate(article.querySelectorAll("p")[1] as HTMLElement, " paragraph.");
    const [start] = locate(article, "First");
    select([start, 0], [end, index + " paragraph.".length]);
    expect(copy(article, TWO_PARAGRAPHS)).toBe(TWO_PARAGRAPHS);
  });

  it("leaves a selection that is partial at both ends to the browser", () => {
    const article = mount(TWO_PARAGRAPHS);
    selectText(article, "bold", "last");
    expect(copy(article, TWO_PARAGRAPHS)).toBeNull();
  });

  it("leaves a selection that starts inside a block to the browser", () => {
    const article = mount(TWO_PARAGRAPHS);
    const second = article.querySelectorAll("p")[1];
    const [start, startIndex] = locate(article, "bold");
    select([start, startIndex], [second, second.childNodes.length]);
    expect(copy(article, TWO_PARAGRAPHS)).toBeNull();
  });

  it("leaves a selection that ends inside a block to the browser", () => {
    const article = mount(TWO_PARAGRAPHS);
    const [end, endIndex] = locate(article, "last");
    select([article.querySelector("p")!, 0], [end, endIndex + "last".length]);
    expect(copy(article, TWO_PARAGRAPHS)).toBeNull();
  });

  it("ignores a following block of which nothing is selected (triple click)", () => {
    const article = mount(TWO_PARAGRAPHS);
    const [first, second] = Array.from(article.querySelectorAll("p"));
    select([first, 0], [second, 0]);
    expect(copy(article, TWO_PARAGRAPHS)).toBe("First **bold** paragraph.");
  });

  it("ignores a preceding block of which nothing is selected", () => {
    const article = mount(TWO_PARAGRAPHS);
    const [first, second] = Array.from(article.querySelectorAll("p"));
    select([first, first.childNodes.length], [second, second.childNodes.length]);
    expect(copy(article, TWO_PARAGRAPHS)).toBe("Second _last_ paragraph.");
  });

  it("stops at the last selected list item, not at the end of its list", () => {
    const source = "Intro\n\n- one\n- two\n- three";
    const article = mount(source);
    selectText(article, "Intro", "one");
    expect(copy(article, source)).toBe("Intro\n\n- one");
  });

  it("keeps a horizontal rule that closes the selection", () => {
    const source = "Above\n\n---\n\nBelow";
    const article = mount(source);
    const [above] = locate(article, "Above");
    const [below] = locate(article, "Below");
    select([above, 0], [below, 0]);
    expect(copy(article, source)).toBe("Above\n\n---");
  });

  it("leaves a selection to the browser when its lines would miss some of it", () => {
    // The note renders last but is written before the closing paragraph.
    const source = "Intro[^n].\n\n[^n]: Note text.\n\nClosing paragraph.";
    const article = mount(source);
    selectText(article, "Intro", "Note text.");
    expect(copy(article, source)).toBeNull();
  });

  it("copies the markdown from the body into a footnote written after it", () => {
    const source = "Intro[^n].\n\nClosing paragraph.\n\n[^n]: Note text.";
    const article = mount(source);
    selectText(article, "Intro", "Note text.");
    expect(copy(article, source)).toBe(source);
  });

  it("leaves a selection ending in unmapped raw HTML to the browser", () => {
    const source = "Intro\n\nMiddle\n\n<div>raw html</div>";
    const article = mount(source);
    selectText(article, "Middle", "raw html");
    expect(copy(article, source)).toBeNull();
  });

  it("leaves a selection of whitespace only to the browser", () => {
    const article = mount(TWO_PARAGRAPHS);
    const [first, second] = Array.from(article.querySelectorAll("p"));
    select([first, first.childNodes.length], [second, 0]);
    expect(copy(article, TWO_PARAGRAPHS)).toBeNull();
  });
});
