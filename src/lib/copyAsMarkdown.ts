/**
 * Intercepts the browser copy event on the rendered markdown article
 * and replaces the clipboard content with the original markdown source
 * lines corresponding to the user's selection.
 *
 * Source lines are only as precise as a block, so they are used only when the
 * selection covers, in full, the blocks at both of its ends (everything in
 * between is then covered too). Any other selection is left to the browser,
 * which copies exactly what was selected, unless it holds math formulas (see
 * `handleCopyFormulas`).
 */

import { enclosingFormula, isFormula, replaceFormulas } from "./math";

/** Text the viewer adds to the document: not part of the source, never required in a selection. */
const GENERATED = ".header-anchor, .footnote-backref, .copy-code-btn, style, script";

/** Elements that are content on their own, with no text of theirs to select. */
const VOID_CONTENT = "img, hr";

/** A piece of the rendered document, and how much of it the selection takes. */
interface Leaf {
  node: Node;
  selected: "none" | "partly" | "fully";
}

/**
 * The content leaves of the container in document order, each marked with how
 * much of it `range` selects. The range boundaries are matched while walking,
 * without comparing positions.
 */
function contentLeaves(container: HTMLElement, range: Range): Leaf[] {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const leaves: Leaf[] = [];
  let inside = false;

  const cross = (node: Node, offset: number) => {
    if (node === startContainer && offset === startOffset) inside = true;
    if (node === endContainer && offset === endOffset) inside = false;
  };

  const walk = (node: Node, generated: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = (node as Text).data;
      if (node === startContainer) inside = true;
      const from = node === startContainer ? startOffset : 0;
      const to = node === endContainer ? endOffset : data.length;
      const contentStart = data.length - data.trimStart().length;
      const contentEnd = data.trimEnd().length;
      if (!generated && contentStart < contentEnd) {
        let selected: Leaf["selected"] = "none";
        if (inside && Math.max(from, contentStart) < Math.min(to, contentEnd)) {
          selected = from <= contentStart && to >= contentEnd ? "fully" : "partly";
        }
        leaves.push({ node, selected });
      }
      if (node === endContainer) inside = false;
      return;
    }
    if (!(node instanceof Element)) return;

    // A formula is taken as a whole: reaching into it from either side selects it.
    if (isFormula(node)) {
      if (node.contains(startContainer)) inside = true;
      if (!generated) leaves.push({ node, selected: inside ? "fully" : "none" });
      if (node.contains(endContainer)) inside = false;
      return;
    }

    const skip = generated || node.matches(GENERATED);
    if (!skip && node.matches(VOID_CONTENT)) {
      leaves.push({ node, selected: inside ? "fully" : "none" });
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      cross(node, i);
      walk(children[i], skip);
    }
    cross(node, children.length);
  };

  walk(container, false);
  return leaves;
}

function findMappedAncestor(node: Node, container: HTMLElement): HTMLElement | null {
  let current: Node | null = node;
  while (current && current !== container) {
    if (current instanceof HTMLElement && current.hasAttribute("data-source-map")) {
      return current;
    }
    current = current.parentNode;
  }
  return null;
}

function parseMap(el: HTMLElement): [number, number] {
  const raw = el.getAttribute("data-source-map")!;
  const [a, b] = raw.split(",").map(Number);
  return [a, b];
}

/**
 * Given a DOM Selection within a source-mapped container, determine which
 * source lines it covers. Returns [startLine, endLine), or null when source
 * lines cannot reproduce the selection exactly: it stops inside a block,
 * reaches content that has no source mapping, or selects nothing.
 */
export function getSourceRange(
  selection: Selection,
  container: HTMLElement,
): [number, number] | null {
  if (selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }

  // The end blocks are those holding the first and last selected content, so a
  // boundary that only touches a neighbouring block (triple click) drops it.
  const leaves = contentLeaves(container, range);
  const selected = leaves.filter((leaf) => leaf.selected !== "none");
  if (selected.length === 0) return null;

  const startEl = findMappedAncestor(selected[0].node, container);
  const endEl = findMappedAncestor(selected[selected.length - 1].node, container);
  if (!startEl || !endEl) return null;

  const covered = leaves.every(
    (leaf) =>
      leaf.selected === "fully" || !(startEl.contains(leaf.node) || endEl.contains(leaf.node)),
  );
  if (!covered) return null;

  // Only the end blocks bound the lines: a list or table lying between them in
  // document order may extend past the last selected item.
  const start = parseMap(startEl)[0];
  const end = parseMap(endEl)[1];

  // Footnotes render away from where they are written, so those lines may not
  // hold everything that is selected.
  const written = selected.every((leaf) => {
    const block = findMappedAncestor(leaf.node, container);
    if (!block) return true; // unmapped raw HTML in between: within the lines
    const line = parseMap(block)[0];
    return line >= start && line < end;
  });
  return written ? [start, end] : null;
}

/** Extract lines [start, end) from a source string. */
export function extractLines(source: string, start: number, end: number): string {
  const lines = source.split("\n");
  return lines.slice(start, end).join("\n");
}

/**
 * The selected text with each formula as its TeX source, or null when the
 * range holds no formula or leaves the container. A range that stops inside a
 * formula takes all of it.
 */
export function textWithSelectedFormulas(range: Range, container: HTMLElement): string | null {
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  const whole = range.cloneRange();
  const first = enclosingFormula(range.startContainer, container);
  if (first) whole.setStartBefore(first);
  const last = enclosingFormula(range.endContainer, container);
  if (last) whole.setEndAfter(last);

  const fragment = whole.cloneContents();
  if (replaceFormulas(fragment) === 0) return null;
  for (const element of Array.from(fragment.querySelectorAll(GENERATED))) element.remove();
  return fragment.textContent;
}

/**
 * Copy event handler for a selection the browser would otherwise copy itself:
 * it would give each formula's hidden MathML and its glyphs one after the
 * other. Returns true if handled, false to fall through.
 */
export function handleCopyFormulas(event: ClipboardEvent, container: HTMLElement): boolean {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;

  const text = textWithSelectedFormulas(selection.getRangeAt(0), container);
  if (text === null) return false;

  event.preventDefault();
  event.clipboardData?.setData("text/plain", text);
  return true;
}

/**
 * Copy event handler. Intercepts the copy and writes original markdown
 * to the clipboard. Returns true if handled, false to fall through.
 */
export function handleCopyAsMarkdown(
  event: ClipboardEvent,
  container: HTMLElement,
  source: string,
): boolean {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) return false;

  const range = getSourceRange(selection, container);
  if (!range) return false;

  const markdown = extractLines(source, range[0], range[1]);
  if (!markdown.trim()) return false;

  event.preventDefault();
  event.clipboardData?.setData("text/plain", markdown);
  return true;
}
