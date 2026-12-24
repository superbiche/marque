import { afterEach, describe, expect, it } from "vitest";
import DOMPurify from "dompurify";
import { _md, extractHeadings, renderMarkdown } from "./markdown";
import { handleCopyAsMarkdown, handleCopyFormulas, textWithSelectedFormulas } from "./copyAsMarkdown";
import { highlightMatches } from "./docSearch";
import {
  anchorFromSelection,
  blockText,
  collectBlocks,
  resolveAnchors,
  resolutionToEntries,
} from "./highlights";
import { applyAllHighlights, clearAllHighlights, passageText } from "./highlightsApply";

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const KEY = new Uint8Array(16).fill(7);

function mount(source: string): HTMLElement {
  const article = document.createElement("article");
  article.innerHTML = renderMarkdown(source);
  document.body.replaceChildren(article);
  return article;
}

/** The first text node equal to `value` among the visible ones (not the MathML copy). */
function visibleText(root: Node, value: string): Text {
  const walk = (node: Node): Text | null => {
    if (node.nodeType === Node.TEXT_NODE) return (node as Text).data === value ? (node as Text) : null;
    if (node instanceof Element && node.classList.contains("katex-mathml")) return null;
    for (const child of Array.from(node.childNodes)) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  const found = walk(root);
  if (!found) throw new Error(`no visible text node ${JSON.stringify(value)}`);
  return found;
}

function select(start: [Node, number], end: [Node, number]): Range {
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return range;
}

function copy(
  handler: (event: ClipboardEvent) => boolean,
): { handled: boolean; text: string | null } {
  let text: string | null = null;
  const handled = handler({
    preventDefault: () => {},
    clipboardData: {
      setData: (_type: string, value: string) => {
        text = value;
      },
    },
  } as unknown as ClipboardEvent);
  return { handled, text };
}

const annotations = (root: ParentNode) =>
  Array.from(root.querySelectorAll('annotation[encoding="application/x-tex"]')).map(
    (a) => a.textContent,
  );

describe("rendering math", () => {
  it("renders $…$ as inline KaTeX", () => {
    const article = mount("Euler: $e^{i\\pi} + 1 = 0$, done.");
    const formula = article.querySelector("p .katex")!;
    expect(formula.querySelector("math")).not.toBeNull();
    expect(formula.querySelector(".katex-html")).not.toBeNull();
    expect(article.querySelector(".katex-display")).toBeNull();
    expect(annotations(article)).toEqual(["e^{i\\pi} + 1 = 0"]);
    expect(article.textContent).not.toContain("$");
  });

  it("renders $$…$$ on its own lines as display KaTeX with its source lines", () => {
    const article = mount("Before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nAfter");
    const block = article.querySelector(".math-block")!;
    expect(block.getAttribute("data-source-map")).toBe("2,5");
    expect(block.querySelector(".katex-display .katex math")).not.toBeNull();
    expect(annotations(block)).toEqual(["\\int_0^1 x\\,dx"]);
    expect(block.textContent).not.toContain("$");
  });

  it("renders one-line and mid-paragraph $$…$$ as display math", () => {
    const article = mount("$$a+b$$\n\nThe sum $$c+d$$ follows.");
    expect(article.querySelector(".math-block .katex-display")).not.toBeNull();
    expect(article.querySelector("p .katex-display")).not.toBeNull();
    expect(annotations(article)).toEqual(["a+b", "c+d"]);
    expect(article.textContent).not.toContain("$");
  });

  it("renders math in lists, tables, quotes and headings", () => {
    const article = mount("- $a$\n\n> $$\n> b\n> $$\n\n| h |\n|---|\n| $c$ |\n\n## The $d$ value");
    expect(annotations(article)).toEqual(["a", "b", "c", "d"]);
  });

  it.each([
    "It costs $5 and $10 today.",
    "Set $HOME and $PATH first.",
    "Choose $$ or $$$ plans.",
    "An escaped \\$x\\$ stays.",
    "Code `$x$` and `$$y$$` stay.",
    "```sh\necho $$ $x$\n```",
    "An unclosed $$ here.",
  ])("leaves %j as text", (source) => {
    expect(mount(source).querySelector(".katex")).toBeNull();
  });

  it("keeps the slug a heading with math had as text", () => {
    const source = "## The $x$ value of $E=mc^2$";
    expect(mount(source).querySelector("h2")!.id).toBe("the-x-value-of-emc2");
    expect(extractHeadings(source)[0].slug).toBe("the-x-value-of-emc2");
  });

  it("shows the source of invalid TeX instead of failing the document", () => {
    const article = mount("Bad $\\frac{1}$ math, and **bold** after.");
    expect(article.querySelector(".katex-error")!.textContent).toBe("\\frac{1}");
    expect(article.querySelector("strong")).not.toBeNull();
  });
});

describe("sanitizing math", () => {
  const RICH = [
    "\\sqrt[3]{x} + \\frac{a}{b}",
    "\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}",
    "\\overrightarrow{AB} \\underbrace{a+b}_{n} \\cancel{x} \\boxed{y} \\phantom{z}",
    "\\color{red}{r} \\colorbox{aqua}{A} \\rule{1em}{0.5em}",
    "\\begin{cases}a & b\\\\ c & d\\end{cases} \\tag{1}",
    "\\begin{array}{|c:c|}\\hline a & b\\\\\\hdashline c & d\\end{array}",
    "\\sum_{i=0}^{n} \\mathbb{R} \\text{if } x \\xrightarrow[\\text{under}]{over} \\widehat{abc}",
  ];

  it("removes nothing from KaTeX output", () => {
    const source = RICH.map((tex) => `$$\n${tex}\n$$`).join("\n\n") + "\n\nand $a_1$ inline";
    const unsanitized = document.createElement("div");
    unsanitized.innerHTML = _md.render(source);
    const sanitized = document.createElement("div");
    sanitized.innerHTML = renderMarkdown(source);

    expect(DOMPurify.removed).toEqual([]);
    const shape = (root: Element) =>
      Array.from(root.querySelectorAll("*")).map(
        (el) => `${el.localName} ${Array.from(el.attributes, (a) => a.name).sort()}`,
      );
    expect(shape(sanitized)).toEqual(shape(unsanitized));
    expect(sanitized.querySelector(".katex-error")).toBeNull();
  });

  /** No element or attribute that runs code, navigates or loads anything. */
  function expectHarmless(article: HTMLElement) {
    expect(article.querySelector("script, iframe, object, embed, annotation-xml, link, meta")).toBeNull();
    for (const el of Array.from(article.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name, `${el.localName} ${attr.name}`).not.toMatch(/^on/i);
        if (/^(href|src|xlink:href|action|formaction)$/i.test(attr.name)) {
          expect(attr.value).not.toMatch(/^\s*(javascript|data:text\/html|vbscript):/i);
        }
      }
    }
  }

  it.each([
    "$\\href{javascript:alert(1)}{click}$",
    "$\\url{javascript:alert(1)}$",
    "$\\includegraphics{https://evil.example/x.png}$",
    "$\\htmlStyle{background:url(https://evil.example/x)}{x}$",
    "$\\htmlData{onclick=alert(1)}{x}$",
    "$\\text{<img src=x onerror=alert(1)>}$",
    "$\\text{</annotation></semantics></math><img src=x onerror=alert(1)>}$",
    "$x</annotation><img src=x onerror=alert(1)>$",
    "$$\n\\href{javascript:alert(1)}{<script>alert(1)</script>}\n$$",
  ])("keeps the hostile formula %j harmless", (source) => {
    const article = mount(source);
    expectHarmless(article);
    // Loads nothing: no element that fetches, no CSS url() in the glyphs.
    expect(article.querySelector("img")).toBeNull();
    for (const el of Array.from(article.querySelectorAll<HTMLElement>("[style]"))) {
      expect(el.getAttribute("style")).not.toContain("url(");
    }
  });

  // No element here is nested in one the sanitizer unwraps: happy-dom's node
  // iterator skips the children an unwrap moves up, unlike a browser's.
  it.each([
    '<math><annotation-xml encoding="text/html"><img src=x onerror=alert(1)></annotation-xml></math>',
    '<math><semantics><annotation encoding="text/html"><script>alert(1)</script></annotation></semantics></math>',
    '<semantics onclick="alert(1)">x</semantics>',
    '<annotation onload="alert(1)">y</annotation>',
    '<math><semantics onclick="alert(1)"><annotation encoding="application/x-tex" onload="alert(1)">y</annotation></semantics></math>',
    '<math><semantics><annotation encoding="application/x-tex"><img src=x onerror=alert(1)></annotation></semantics></math>',
  ])("keeps the raw HTML payload %j harmless", (payload) => {
    expectHarmless(mount(payload));
  });

  it.each(["annotation", "semantics"])(
    "keeps the text of a paragraph that mentions <%s> outside math",
    (tag) => {
      const article = mount(`Add the <${tag}> tag, then **rebuild**.`);
      expect(article.querySelector("p")!.textContent).toBe("Add the  tag, then rebuild.");
      expect(article.querySelector(tag)).toBeNull();
    },
  );

  it("bounds the size a formula may ask for", () => {
    const article = mount("$\\rule{10000em}{10000em}$");
    const styles = Array.from(article.querySelectorAll("[style]"), (el) => el.getAttribute("style"));
    expect(styles.join(" ")).not.toContain("10000em");
  });

  it("stops a macro expansion bomb", () => {
    const article = mount("$\\def\\a{\\a\\a}\\a$ after");
    expect(article.querySelector(".katex-error")).not.toBeNull();
    expect(article.textContent).toContain("after");
  });
});

describe("copying math", () => {
  const SOURCE = "Value $x^2$ grows.";

  it("copies the markdown of a block selected from its visible glyphs", () => {
    const article = mount("$x^2$ grows.");
    const tail = visibleText(article, " grows.");
    select([visibleText(article, "x"), 0], [tail, tail.length]);
    expect(copy((e) => handleCopyAsMarkdown(e, article, "$x^2$ grows.")).text).toBe("$x^2$ grows.");
  });

  it("copies the markdown of a display formula", () => {
    const source = "$$\na = b\n$$";
    const article = mount(source);
    select([visibleText(article, "a"), 0], [visibleText(article, "b"), 1]);
    expect(copy((e) => handleCopyAsMarkdown(e, article, source)).text).toBe(source);
  });

  it("copies a partial selection with the formula as its source", () => {
    const article = mount(SOURCE);
    const lead = visibleText(article, "Value ");
    select([lead, 2], [visibleText(article, "2"), 1]);
    expect(copy((e) => handleCopyAsMarkdown(e, article, SOURCE)).handled).toBe(false);
    expect(copy((e) => handleCopyFormulas(e, article)).text).toBe("lue $x^2$");
  });

  it("delimits a display formula with $$ in a partial selection", () => {
    const source = "Intro text\n\n$$\ny\n$$\n\nOutro text";
    const article = mount(source);
    const range = select([visibleText(article, "Intro text"), 6], [visibleText(article, "y"), 1]);
    expect(textWithSelectedFormulas(range, article)?.replace(/\s+/g, " ").trim()).toBe("text $$y$$");
  });

  it("leaves a selection without math to the browser", () => {
    const article = mount(SOURCE);
    select([visibleText(article, "Value "), 0], [visibleText(article, "Value "), 3]);
    expect(copy((e) => handleCopyFormulas(e, article))).toEqual({ handled: false, text: null });
  });
});

describe("finding and highlighting around math", () => {
  it("does not match the hidden MathML copy of a formula", () => {
    const article = mount("$q$ and q");
    expect(highlightMatches(article, "q").matches).toHaveLength(2);
  });

  it("reads a formula as its source in block text", () => {
    const article = mount("Value $x^2$ grows.");
    expect(blockText(article.querySelector("p")!, article)).toBe("Value $x^2$ grows.");
  });

  it("keeps a highlight saved over the formula's text before it was rendered", () => {
    // What the article held before math rendering: the literal source.
    const before = document.createElement("article");
    before.innerHTML = '<p data-source-map="0,1">Value $x^2$ grows.</p>';
    document.body.replaceChildren(before);
    const text = before.querySelector("p")!.firstChild!;
    const anchor = anchorFromSelection(select([text, 6], [text, 17]), before, KEY)!;
    const highlight = { id: "h1", colour: "yellow" as const, anchor, createdAt: "", updatedAt: "" };

    const article = mount("Value $x^2$ grows.");
    const resolution = resolveAnchors(article, [highlight], KEY);
    expect(resolution.orphaned).toEqual([]);
    expect(resolutionToEntries(article, resolution)[0].passage).toBe("$x^2$ grows");
  });

  it("highlights a formula whole and reads it back as source", () => {
    const article = mount("Value $x^2$ grows.");
    const tail = visibleText(article, " grows.");
    const anchor = anchorFromSelection(
      select([visibleText(article, "x"), 0], [tail, 6]),
      article,
      KEY,
    )!;
    const highlight = { id: "h1", colour: "blue" as const, anchor, createdAt: "", updatedAt: "" };

    applyAllHighlights(article, resolveAnchors(article, [highlight], KEY));
    const formula = article.querySelector(".katex")!;
    expect(formula.parentElement!.classList.contains("marque-highlight")).toBe(true);
    expect(formula.querySelector(".marque-highlight")).toBeNull();
    expect(passageText(article, "h1")).toBe("$x^2$ grows");

    clearAllHighlights(article);
    expect(article.innerHTML).toBe(renderMarkdown("Value $x^2$ grows."));
  });

  it("highlights a display formula around its display wrapper", () => {
    const article = mount("$$\ny\n$$");
    const glyph = visibleText(article, "y");
    const anchor = anchorFromSelection(select([glyph, 0], [glyph, 1]), article, KEY)!;
    const highlight = { id: "h2", colour: "pink" as const, anchor, createdAt: "", updatedAt: "" };

    applyAllHighlights(article, resolveAnchors(article, [highlight], KEY));
    expect(article.querySelector(".marque-highlight > .katex-display")).not.toBeNull();
    expect(passageText(article, "h2")).toBe("$$y$$");
    expect(collectBlocks(article)[0].text).toBe("$$y$$");
  });
});
