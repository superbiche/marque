import { resolveReference } from "./paths";

export type LinkTarget =
  | { kind: "anchor"; slug: string }
  | { kind: "external"; url: string }
  | { kind: "markdown"; path: string; fragment?: string }
  | { kind: "path"; path: string }
  | { kind: "unresolved" };

const MARKDOWN_EXTENSION = /\.(?:md|markdown|mdown|mkd|mdx)$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** Classify a raw markdown href for in-app navigation or system opening. */
export function classifyLink(href: string, currentFilePath?: string): LinkTarget {
  const decoded = decodeHref(href);

  if (decoded.startsWith("#")) {
    return { kind: "anchor", slug: decoded.slice(1) };
  }

  if (SCHEME.test(decoded)) {
    return { kind: "external", url: decoded };
  }

  const hash = decoded.indexOf("#");
  const pathPart = hash < 0 ? decoded : decoded.slice(0, hash);
  const fragment = hash < 0 ? undefined : decoded.slice(hash + 1);
  const path = resolveReference(pathPart, currentFilePath);
  if (path === null) return { kind: "unresolved" };

  if (MARKDOWN_EXTENSION.test(path)) {
    return fragment === undefined
      ? { kind: "markdown", path }
      : { kind: "markdown", path, fragment };
  }

  return { kind: "path", path };
}
