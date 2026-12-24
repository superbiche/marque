/**
 * Math formulas: KaTeX rendering, and reading a rendered formula back.
 *
 * A rendered formula holds its content twice (visible glyphs, plus a hidden
 * MathML copy that carries the TeX source), so its DOM text is not readable.
 * Everything that reads text from a document treats a formula as one unit
 * standing for `$tex$` or `$$tex$$`, through the helpers below.
 */

import katex from "katex";

/** Largest size, in em, a document may ask for (`\rule`, `\kern`, …). */
const MAX_SIZE_EM = 50;

export function renderTex(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      // Invalid TeX renders as its source, in the error colour.
      throwOnError: false,
      strict: "ignore",
      // Documents are untrusted: no \href, \url, \includegraphics or \html*.
      trust: false,
      maxSize: MAX_SIZE_EM,
    });
  } catch {
    // Not a parse error (for example nesting deep enough to overflow the stack).
    const code = document.createElement("code");
    code.textContent = tex;
    return code.outerHTML;
  }
}

/**
 * Whether the element is a whole formula: the display wrapper, or the inline
 * formula itself.
 */
export function isFormula(node: Node): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false;
  if (node.classList.contains("katex-display")) return true;
  return (
    node.classList.contains("katex") &&
    !node.parentElement?.classList.contains("katex-display")
  );
}

/** The formula holding `node` (or `node` itself) below `container`, if any. */
export function enclosingFormula(node: Node, container: Node): HTMLElement | null {
  let current: Node | null = node;
  while (current && current !== container) {
    if (isFormula(current)) return current;
    current = current.parentNode;
  }
  return null;
}

/** The delimited TeX source of a formula element. */
export function formulaSource(formula: Element): string {
  const tex = formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
  if (tex == null) return formula.textContent ?? "";
  const delimiter = formula.classList.contains("katex-display") ? "$$" : "$";
  return `${delimiter}${tex.trim()}${delimiter}`;
}

/** Replace every formula below `root` with its source. Returns how many were replaced. */
export function replaceFormulas(root: ParentNode): number {
  const formulas = Array.from(root.querySelectorAll(".katex-display, .katex")).filter(isFormula);
  for (const formula of formulas) formula.replaceWith(formulaSource(formula));
  return formulas.length;
}

/** `textContent`, with formulas read as their source. */
export function textWithFormulas(node: Node): string {
  if (isFormula(node)) return formulaSource(node);
  const copy = node.cloneNode(true);
  if (copy instanceof Element || copy instanceof DocumentFragment) replaceFormulas(copy);
  return copy.textContent ?? "";
}
